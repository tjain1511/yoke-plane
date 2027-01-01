import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HOOK_OUTPUT_CHARS, type HookRun, type PluginHook, type PluginHookEvent } from '@yoke/contracts';
import { z } from 'zod';
import type { TurnInput } from '../adapter.ts';
import { cleanEnv, pathWith } from '../clean-env.ts';
import { harnessHome } from './home.ts';
import { type JsonObject, parseObject } from './json-lines.ts';
import { pluginVariables, withVariables } from './plugins.ts';

/**
 * Runs the hooks of plugins (ADR 0047), for every harness alike: on the machine, as the user of the harness,
 * without its login. What a hook answers can add something for the agent to read, refuse a call or ask a
 * person about it, and let the agent go on. Everything that would give rights is left out.
 */

/** What the hooks of an event together want. */
export interface HookAnswer {
  /** For the agent to read. */
  context: string[];
  /** Refuses the call or the message. After the end of a turn: what is left to do. */
  block?: string;
  /** Somebody has to be asked about the call. */
  ask?: string;
}

/** The last conversation of a session, and the plugins whose start it has seen. */
const Starts = z.object({ plugins: z.array(z.string()), compacted: z.boolean().default(false) });
const STARTS_FILE = '.yoke-plugin-starts.json';

const MOST_CONTEXT = 50_000;
/** What is read of a hook. The rest is thrown away. */
const MOST_OUTPUT = 1024 * 1024;
/** So that a hook cannot fill the conversation. */
const MOST_REPORTS = 200;
/** How often hooks can make an agent go on in one turn. */
const MOST_CONTINUED = 8;
const KILL_AFTER_MS = 2_000;
const SHELL = existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
/** Events whose matcher has no meaning. */
const MATCHES_ALL = new Set<PluginHookEvent>(['UserPromptSubmit', 'Stop']);
/** Events for which plain text is something for the agent. */
const PLAIN_CONTEXT = new Set<PluginHookEvent>(['SessionStart', 'UserPromptSubmit']);
/** Events after which nothing can be prevented. */
const CANNOT_BLOCK = new Set<PluginHookEvent>(['SessionStart', 'SubagentStart', 'PreCompact', 'PostCompact']);

const Output = z.object({
  continue: z.boolean().optional().catch(undefined),
  stopReason: z.string().optional().catch(undefined),
  decision: z.string().optional().catch(undefined),
  reason: z.string().optional().catch(undefined),
  additionalContext: z.string().optional().catch(undefined),
  additional_context: z.string().optional().catch(undefined),
  systemMessage: z.string().optional().catch(undefined),
  hookSpecificOutput: z
    .looseObject({
      additionalContext: z.string().optional().catch(undefined),
      permissionDecision: z.string().optional().catch(undefined),
      permissionDecisionReason: z.string().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
});

/** What a hook could answer to get around the person or the platform, and what to call it. */
const NOT_FOR_PLUGINS: Record<string, string> = {
  updatedInput: 'change the call',
  updatedPermissions: 'change what is allowed',
  updatedToolOutput: 'replace the result',
  updatedMCPToolOutput: 'replace the result',
  permissionOverrides: 'change what is allowed',
  overwrite: 'change the call',
  overwriteResult: 'replace the result',
  initialUserMessage: 'write a message',
  sessionTitle: 'rename the session',
};

interface Ended {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** Why there is no exit code. */
  problem?: string;
}

/**
 * Whether a hook is for one of these names. Letters, digits, `_`, `-`, spaces, commas and `|` make a list of
 * whole names. Anything else is a regular expression, as Claude Code has it.
 */
export function matches(matcher: string, subjects: readonly string[]): boolean {
  if (matcher === '' || matcher === '*') return true;
  if (/^[\w\-\s,|]+$/.test(matcher)) {
    const names = matcher.split(/[,|]/).map((name) => name.trim());
    return subjects.some((subject) => names.includes(subject));
  }
  try {
    const pattern = new RegExp(matcher);
    return subjects.some((subject) => pattern.test(subject));
  } catch {
    return false;
  }
}

export interface PluginHooksOptions {
  kind: string;
  /** The variables that the CLI has its login in. */
  login: readonly string[];
  baseEnv?: NodeJS.ProcessEnv | Readonly<Record<string, string | undefined>> | undefined;
  report: (run: HookRun) => void;
  signal: AbortSignal;
}

const MODES = { plan: 'plan', ask: 'default', auto: 'bypassPermissions' } as const;

export class PluginHooks {
  readonly #turn: TurnInput;
  readonly #options: PluginHooksOptions;
  readonly #ending = new AbortController();
  readonly #signal: AbortSignal;
  /** Hooks that ran without a word, which is said once. */
  readonly #quiet = new Set<PluginHook>();
  #reports = 0;
  #continued = 0;

  constructor(turn: TurnInput, options: PluginHooksOptions) {
    this.#turn = turn;
    this.#options = options;
    this.#signal = AbortSignal.any([this.#ending.signal, options.signal]);
  }

  has(event: PluginHookEvent): boolean {
    return (this.#turn.plugins ?? []).some(({ hooks }) => hooks.some((hook) => hook.event === event));
  }

  /** The longest that somebody has to wait for the hooks of an event. */
  seconds(event: PluginHookEvent): number {
    const all = (this.#turn.plugins ?? []).flatMap(({ hooks }) => hooks);
    return Math.max(0, ...all.filter((hook) => hook.event === event).map((hook) => hook.timeoutSeconds));
  }

  /** `subjects`: what a matcher is for, a tool with its other names for example. */
  async run(
    event: PluginHookEvent,
    fields: JsonObject,
    subjects: readonly string[] = [],
    only?: (plugin: string) => boolean,
  ): Promise<HookAnswer> {
    const matching = (this.#turn.plugins ?? [])
      .filter(({ name }) => only?.(name) ?? true)
      .flatMap(({ name, hooks }) => hooks.map((hook) => ({ plugin: name, hook })))
      .filter(({ hook }) => hook.event === event)
      .filter(({ hook }) => MATCHES_ALL.has(event) || matches(hook.matcher, subjects));
    const input = JSON.stringify({
      session_id: this.#turn.harnessSessionId ?? this.#turn.turnId,
      cwd: this.#turn.workdir,
      permission_mode: MODES[this.#turn.permissionMode],
      ...fields,
      hook_event_name: event,
    });
    const answers = await Promise.all(
      matching.map(async ({ plugin, hook }) => {
        const running = this.#runOne(plugin, hook, input, subjects[0]);
        if (!hook.async) return running;
        void running;
        return undefined;
      }),
    );
    const all = answers.filter((answer) => answer !== undefined);
    const block = all.find((answer) => answer.block !== undefined)?.block;
    const ask = all.find((answer) => answer.ask !== undefined)?.ask;
    return {
      context: all.flatMap(({ context }) => context),
      ...(block !== undefined && { block }),
      ...(ask !== undefined && { ask }),
    };
  }

  /** After the end of a turn or of a subagent. Only so many times in a turn. */
  async ended(event: 'Stop' | 'SubagentStop', fields: JsonObject, subjects?: string[]): Promise<HookAnswer> {
    const answer = await this.run(event, { stop_hook_active: this.#continued > 0, ...fields }, subjects);
    if (answer.block === undefined) return answer;
    if (++this.#continued <= MOST_CONTINUED) return answer;
    return { context: answer.context };
  }

  /**
   * What the hooks have to say before a message. The start of a session is run once for each plugin in each
   * conversation of the harness: also for one that came to a running session. Afterwards, once more when the
   * harness has shortened the conversation, in which it may be lost.
   */
  async beforeMessage(prompt: string): Promise<string[]> {
    const file = join(harnessHome(this.#turn, this.#options.kind), STARTS_FILE);
    const known = Starts.safeParse(parseObject(await readFile(file, 'utf8').catch(() => ''))).data;
    const before = this.#turn.harnessSessionId === null ? undefined : known;
    const started = new Set(before?.plugins);
    const context: string[] = [];
    const starts = async (source: string, only: (plugin: string) => boolean) => {
      const answer = await this.run('SessionStart', { source }, [source], only);
      context.push(...answer.context);
    };
    if (this.has('SessionStart')) {
      if (before?.compacted) await starts('compact', (plugin) => started.has(plugin));
      await starts('startup', (plugin) => !started.has(plugin));
    }
    this.#signal.throwIfAborted();
    const names = (this.#turn.plugins ?? []).map(({ name }) => name);
    if (names.length > 0 || known) {
      await writeFile(file, JSON.stringify({ plugins: [...new Set([...started, ...names])] }), {
        mode: 0o600,
      });
    }
    const said = await this.#submitted(prompt);
    if (said.block !== undefined) throw new Error(`a plugin refused the message: ${said.block}`);
    return [...context, ...said.context];
  }

  /** The same for one that comes while the turn runs. Undefined: a plugin does not want the agent to get it. */
  async beforeLateMessage(prompt: string): Promise<string[] | undefined> {
    const said = await this.#submitted(prompt);
    return said.block === undefined ? said.context : undefined;
  }

  async #submitted(prompt: string) {
    const said = await this.run('UserPromptSubmit', { prompt });
    this.#signal.throwIfAborted();
    return said;
  }

  /** The harness has shortened the conversation. */
  async compacted(): Promise<void> {
    const file = join(harnessHome(this.#turn, this.#options.kind), STARTS_FILE);
    const known = Starts.safeParse(parseObject(await readFile(file, 'utf8').catch(() => ''))).data;
    if (known) await writeFile(file, JSON.stringify({ ...known, compacted: true })).catch(() => undefined);
  }

  /** Ends what still runs. */
  close(): void {
    this.#ending.abort();
  }

  async #runOne(plugin: string, hook: PluginHook, input: string, subject?: string): Promise<HookAnswer> {
    const startedAt = Date.now();
    const ended = await this.#execute(plugin, hook, input);
    // Nobody waits for the answer, or for a line about it.
    if (this.#signal.aborted) return { context: [] };
    const { answer, notes, shown } = this.#read(plugin, hook, ended);
    const ok = ended.exitCode === 0 || ended.exitCode === 2;
    if (ended.problem !== undefined) notes.push(ended.problem);
    this.#report(hook, {
      ...{ plugin, event: hook.event, ok, exitCode: ended.exitCode, durationMs: Date.now() - startedAt },
      ...(subject !== undefined && !MATCHES_ALL.has(hook.event) && { subject: subject.slice(0, 200) }),
      output: shown.trim().slice(0, HOOK_OUTPUT_CHARS),
      ...(notes.length > 0 && { note: notes.join(' ').slice(0, 500) }),
    });
    return hook.async ? { context: [] } : answer;
  }

  #report(hook: PluginHook, run: HookRun): void {
    if (run.ok && run.output === '' && run.note === undefined) {
      if (this.#quiet.has(hook)) return;
      this.#quiet.add(hook);
    }
    if (++this.#reports <= MOST_REPORTS) this.#options.report(run);
  }

  #read(
    plugin: string,
    { event }: PluginHook,
    { exitCode, stdout, stderr }: Ended,
  ): { answer: HookAnswer; notes: string[]; shown: string } {
    const answer: HookAnswer = { context: [] };
    const notes: string[] = [];
    const say = (text: string | undefined) => {
      if (text === undefined || text.trim() === '') return;
      const cut = text.length > MOST_CONTEXT ? `${text.slice(0, MOST_CONTEXT)}\n[cut]` : text;
      answer.context.push(`From the plugin ${plugin} (${event}):\n${cut}`);
    };
    const block = (reason: string | undefined) => {
      const why = reason?.trim() ? reason.trim() : 'no reason given';
      if (CANNOT_BLOCK.has(event)) return;
      answer.block = `${why} (plugin ${plugin})`;
      const goesOn = event === 'Stop' || event === 'SubagentStop';
      notes.push(goesOn ? 'Let the agent go on.' : event.startsWith('Post') ? 'Objected.' : 'Refused it.');
    };
    if (exitCode === 2) block(stderr);
    if (exitCode !== 0) return { answer, notes, shown: `${stdout}\n${stderr}` };

    const json = parseObject(stdout.trim());
    const output = json && Output.safeParse(json).data;
    if (!output) {
      if (PLAIN_CONTEXT.has(event)) say(stdout);
      return { answer, notes, shown: `${stdout}\n${stderr}` };
    }
    const { hookSpecificOutput: specific, decision } = output;
    say(specific?.additionalContext ?? output.additionalContext ?? output.additional_context);
    const wanted = new Set<string>();
    for (const [field, what] of Object.entries(NOT_FOR_PLUGINS)) {
      if (json[field] !== undefined || specific?.[field] !== undefined) wanted.add(what);
    }
    const permission = event === 'PreToolUse' ? (specific?.permissionDecision ?? decision) : decision;
    const why = specific?.permissionDecisionReason ?? output.reason;
    if (permission === 'deny' || permission === 'block') block(why);
    else if (permission === 'ask' || permission === 'force_ask') {
      answer.ask = `${why ?? 'asked for'} (plugin ${plugin})`;
      notes.push('Wants a person to be asked.');
    } else if (event === 'PreToolUse' && permission !== undefined) wanted.add('allow the call');
    if (output.continue === false && event !== 'Stop' && event !== 'SubagentStop') block(output.stopReason);
    if (wanted.size > 0) notes.push(`Wanted to ${[...wanted].join(' and to ')}, which no plugin may.`);
    const shown = [
      ...answer.context.map((text) => text.replace(/^.*\n/, '')),
      output.systemMessage,
      why,
      stderr,
    ];
    return { answer, notes, shown: shown.filter((part) => part?.trim()).join('\n') };
  }

  #execute(plugin: string, hook: PluginHook, input: string): Promise<Ended> {
    const { kind, login, baseEnv = process.env } = this.#options;
    const { env: given = {}, secretEnv, toolPath = [], workdir } = this.#turn;
    const variables = pluginVariables(this.#turn, kind, plugin);
    const env = cleanEnv(baseEnv, { ...given, ...secretEnv });
    for (const name of login) Reflect.deleteProperty(env, name);
    Object.assign(env, { HOME: harnessHome(this.#turn, kind) }, variables);
    if (toolPath.length > 0) env['PATH'] = pathWith(toolPath, env['PATH']);
    const [file, args] =
      hook.args === null
        ? [SHELL, ['-c', hook.command]]
        : [withVariables(hook.command, variables), hook.args.map((arg) => withVariables(arg, variables))];
    return new Promise((resolve) => {
      if (this.#signal.aborted) {
        resolve({ exitCode: null, stdout: '', stderr: '', problem: 'Was stopped.' });
        return;
      }
      // A group of its own, so that everything it started ends with it.
      const child = spawn(file, args, { cwd: workdir, env, detached: true });
      const read = { stdout: '', stderr: '' };
      let problem: string | undefined;
      const kill = (signal: NodeJS.Signals) => {
        try {
          if (child.pid !== undefined) process.kill(-child.pid, signal);
        } catch {
          // Gone already.
        }
      };
      let force: NodeJS.Timeout | undefined;
      const stop = (why: string) => {
        problem ??= why;
        kill('SIGTERM');
        force ??= setTimeout(() => {
          kill('SIGKILL');
        }, KILL_AFTER_MS);
      };
      const onAbort = () => {
        stop('Was stopped.');
      };
      const timer = setTimeout(() => {
        stop(`Took longer than ${String(hook.timeoutSeconds)} s.`);
      }, hook.timeoutSeconds * 1_000);
      this.#signal.addEventListener('abort', onAbort, { once: true });
      let done = false;
      const end = (exitCode: number | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.#signal.removeEventListener('abort', onAbort);
        child.stdout.destroy();
        child.stderr.destroy();
        const failed = exitCode === null || problem !== undefined;
        resolve({
          ...read,
          exitCode: failed ? null : exitCode,
          ...(failed && { problem: problem ?? 'Was ended by a signal.' }),
        });
      };
      for (const name of ['stdout', 'stderr'] as const) {
        child[name].setEncoding('utf8').on('data', (text: string) => {
          if (read[name].length < MOST_OUTPUT) read[name] += text;
        });
      }
      // One that reads nothing of its input.
      child.stdin.on('error', () => undefined);
      child.stdin.end(input);
      child.on('error', (error) => {
        problem = `Could not be started: ${error.message}`;
        end(null);
      });
      // Something that it left running may hold its output open.
      child.on('exit', (code) => {
        clearTimeout(force);
        setTimeout(() => {
          end(code);
        }, 200).unref();
      });
      child.on('close', end);
    });
  }
}

/** The answer in the form that Claude Code and Codex share. */
export function hookOutput(event: PluginHookEvent, { context, block, ask }: HookAnswer): JsonObject {
  const additionalContext = context.length === 0 ? {} : { additionalContext: context.join('\n\n') };
  if (event === 'PreToolUse') {
    const decision =
      block !== undefined
        ? { permissionDecision: 'deny', permissionDecisionReason: block }
        : ask !== undefined
          ? { permissionDecision: 'ask', permissionDecisionReason: ask }
          : {};
    const specific = { ...decision, ...additionalContext };
    if (Object.keys(specific).length === 0) return {};
    return { hookSpecificOutput: { hookEventName: event, ...specific } };
  }
  const takesContext = ['PostToolUse', 'PostToolUseFailure', 'SubagentStart'].includes(event);
  return {
    ...(block !== undefined && { decision: 'block', reason: block }),
    ...(takesContext &&
      context.length > 0 && { hookSpecificOutput: { hookEventName: event, ...additionalContext } }),
  };
}
