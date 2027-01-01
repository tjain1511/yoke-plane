import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { HarnessEvent } from '@yoke/contracts';
import { z } from 'zod';
import type { TurnInput } from '../adapter.ts';
import { cleanEnv, pathWith } from '../clean-env.ts';
import { OutputBuffer } from '../cli/file-tail.ts';
import { EventQueue } from '../cli/event-queue.ts';
import { SecretFilter } from '../cli/redaction.ts';
import { RunningActivities } from '../cli/running-activities.ts';
import { TurnOutput, type Outcome } from '../cli/turn-output.ts';
import type { TurnControl } from '../control.ts';

const LINE_MS = 250;
const OUTPUT_CHARS = 512 * 1024;
const DEFAULT_LIMIT_MS = 30 * 60_000;
/** The names of tools that change nothing. */
const READING = /^(read|list|get|search)/;

const Seconds = z.number().min(0).max(3_600);
/** `/background`: a command that prints a line now and then. */
export const FakeCommand = z.strictObject({
  command: z.string().min(1),
  title: z.string().optional(),
  seconds: Seconds.default(1),
  exit: z.number().int().default(0),
  /** Really runs it, in a shell of its own, instead of pretending to. */
  real: z.boolean().default(false),
});
export type FakeCommand = z.infer<typeof FakeCommand>;

export interface FakeAgent {
  title: string;
  /** What it does, one after the other: say something, wait, call a tool, or start something itself. */
  do?: (
    | string
    | { wait: number }
    | { server: string; tool: string; args?: unknown; seconds?: number }
    | { agent: FakeAgent }
    | { background: z.input<typeof FakeCommand> }
  )[];
  /** The main agent waits for it. */
  foreground?: boolean;
  fail?: string;
  role?: string;
  model?: string;
  /** What each step uses. */
  tokens?: number;
}
/** `/agent`: a subagent. */
export const FakeAgent: z.ZodType<FakeAgent> = z.lazy(() =>
  z.strictObject({
    title: z.string().min(1),
    do: z
      .array(
        z.union([
          z.string(),
          z.strictObject({ wait: Seconds }),
          z.strictObject({
            server: z.string(),
            tool: z.string(),
            args: z.unknown().optional(),
            seconds: Seconds.optional(),
          }),
          z.strictObject({ agent: FakeAgent }),
          z.strictObject({ background: FakeCommand }),
        ]),
      )
      .optional(),
    foreground: z.boolean().optional(),
    fail: z.string().optional(),
    role: z.string().optional(),
    model: z.string().optional(),
    tokens: z.number().int().positive().optional(),
  }),
) as z.ZodType<FakeAgent>;

/** The subagents and commands of one fake turn. They go through the same code as those of the real CLIs. */
export class FakeActivities {
  readonly #turn: TurnInput;
  readonly #control: TurnControl;
  readonly #queue: EventQueue;
  readonly #output: TurnOutput;
  readonly #running: RunningActivities;
  /** Resolves when nothing runs any more, or nothing that is worth waiting for. */
  readonly #finished: Promise<Outcome>;
  #answered = false;
  #calls = 0;
  #count = 0;

  constructor(turn: TurnInput, control: TurnControl, queue: EventQueue) {
    this.#turn = turn;
    this.#control = control;
    this.#queue = queue;
    const reads = ({ tool }: { tool: string }) => READING.test(tool);
    this.#output = new TurnOutput(turn, control, queue, new SecretFilter(turn.secretEnv), reads);
    let finish: (outcome: Outcome) => void = () => undefined;
    this.#finished = new Promise((resolve) => {
      finish = resolve;
    });
    this.#running = new RunningActivities(this.#output, finish, {
      ...{ limitMs: turn.backgroundMs ?? DEFAULT_LIMIT_MS, followUpMs: 3_000, outputMs: LINE_MS },
    });
    control.onRequest(this.#running);
  }

  /** The main agent has answered. Resolves when the turn may end. */
  async settled(): Promise<void> {
    this.#answered = true;
    this.#running.answered({ ok: true });
    await Promise.race([this.#finished, this.#interrupted()]);
  }

  close(): void {
    this.#running.close();
  }

  async startAgent(agent: FakeAgent, callId: string | null, parentId: string | null = null): Promise<void> {
    const id = `agent-${String(++this.#count)}`;
    const abort = this.#begin(id, callId, parentId, {
      ...{ kind: 'subagent', title: agent.title, detail: `Do this: ${agent.title}` },
      ...(agent.role !== undefined && { role: agent.role }),
    });
    const work = this.#runAgent({ id, parentId }, agent, abort.signal);
    if (agent.foreground) await work;
    else this.#watch(work);
  }

  startCommand(command: FakeCommand, callId: string | null, parentId: string | null = null): void {
    const id = `command-${String(++this.#count)}`;
    const { command: detail, title = detail } = command;
    const abort = this.#begin(id, callId, parentId, { kind: 'background_command', title, detail });
    this.#watch(
      command.real ? this.#runProcess(id, detail, abort.signal) : this.#runCommand(id, command, abort.signal),
    );
  }

  #begin(
    id: string,
    callId: string | null,
    parentId: string | null,
    what: { kind: 'subagent' | 'background_command'; title: string; detail: string; role?: string },
  ): AbortController {
    const abort = new AbortController();
    this.#running.started({ id, ...what, callId, parentId, reports: 'progress' }, () => {
      abort.abort();
    });
    return abort;
  }

  async #runAgent(
    { id, parentId }: { id: string; parentId: string | null },
    agent: FakeAgent,
    stop: AbortSignal,
  ): Promise<void> {
    const signal = AbortSignal.any([stop, this.#control.signal]);
    const { model, tokens } = agent;
    let said = '';
    let used = 0;
    if (model !== undefined) this.#running.progress(id, { model });
    try {
      for (const step of agent.do ?? []) {
        if (tokens !== undefined) this.#running.progress(id, { tokens: (used += tokens) });
        if (typeof step === 'string') {
          said = step;
          this.#output.activityMessage(id, step);
        } else if ('wait' in step) await sleep(step.wait * 1_000, undefined, { signal });
        else if ('agent' in step) await this.startAgent(step.agent, null, id);
        else if ('background' in step) this.startCommand(FakeCommand.parse(step.background), null, id);
        else {
          const { server, tool, args = {}, seconds = 0 } = step;
          const call = { callId: `${id}-call-${String(++this.#calls)}`, server, tool, args, activityId: id };
          const verdict = await Promise.race([this.#output.authorize(call), this.#aborted(signal)]);
          if (verdict.allow) await sleep(seconds * 1_000, undefined, { signal });
          this.#output.toolCompleted(
            call.callId,
            verdict.allow ? { ok: true, text: `${server}:${tool}` } : { ok: false, error: verdict.reason },
          );
        }
      }
      await this.#end({ id, parentId }, agent, said);
    } catch (error) {
      if (this.#control.signal.aborted) return;
      if (!stop.aborted) throw error;
      this.#running.ended(id, { status: 'cancelled', ending: 'stopped', exitCode: null, result: null });
    }
  }

  /** The main agent hears of one that it did not wait for, and says something about it. */
  async #end(
    { id, parentId }: { id: string; parentId: string | null },
    { title, foreground, fail }: FakeAgent,
    said: string,
  ): Promise<void> {
    const reports = this.#answered && !foreground && parentId === null;
    if (reports) this.#running.expectFollowUp(id);
    this.#running.ended(id, {
      ...{ status: fail === undefined ? 'completed' : 'failed', ending: 'finished', exitCode: null },
      result: fail ?? (said || null),
    });
    if (!reports) return;
    await sleep(50, undefined, { signal: this.#control.signal });
    this.#running.working();
    this.#running.followedUp(id);
    const text = `${title} is done: ${fail ?? (said || 'nothing to report')}`;
    this.#queue.push({ type: 'message.delta', text });
    this.#queue.push({ type: 'message.completed', text, final: true });
    this.#running.answered({ ok: true });
  }

  async #runCommand(id: string, { seconds, exit }: FakeCommand, stop: AbortSignal): Promise<void> {
    const signal = AbortSignal.any([stop, this.#control.signal]);
    const output = new OutputBuffer(OUTPUT_CHARS);
    this.#running.reportOutput(id, output.read);
    try {
      for (let line = 1; line <= Math.max(1, (seconds * 1_000) / LINE_MS); line++) {
        output.add(`line ${String(line)}\n`);
        await sleep(Math.min(LINE_MS, seconds * 1_000), undefined, { signal });
      }
      const status = exit === 0 ? 'completed' : 'failed';
      this.#running.ended(id, { status, ending: 'finished', exitCode: exit, result: null });
    } catch (error) {
      if (this.#control.signal.aborted) return;
      if (!stop.aborted) throw error;
      this.#running.ended(id, { status: 'cancelled', ending: 'stopped', exitCode: null, result: null });
    }
  }

  /** As a real harness does it: in a process group of its own, which a stop ends. */
  async #runProcess(id: string, command: string, stop: AbortSignal): Promise<void> {
    const { workdir, toolPath, env: given, secretEnv } = this.#turn;
    const env = cleanEnv(process.env, { ...given, ...secretEnv });
    env['PATH'] = pathWith(toolPath, env['PATH']);
    const output = new OutputBuffer(OUTPUT_CHARS);
    const child = spawn('/bin/sh', ['-c', command], {
      ...{ cwd: workdir, env, detached: true },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.#running.reportOutput(id, output.read);
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (text: string) => {
        output.add(text);
      });
    }
    const end = () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGTERM');
      } catch {
        // It has just ended.
      }
    };
    const signal = AbortSignal.any([stop, this.#control.signal]);
    signal.addEventListener('abort', end, { once: true });
    const [code] = (await once(child, 'exit')) as [number | null];
    signal.removeEventListener('abort', end);
    if (this.#control.signal.aborted) return;
    this.#running.ended(
      id,
      stop.aborted
        ? { status: 'cancelled', ending: 'stopped', exitCode: null, result: null }
        : { status: code === 0 ? 'completed' : 'failed', ending: 'finished', exitCode: code, result: null },
    );
  }

  /** Nobody awaits it. When it breaks, so does the turn. */
  #watch(work: Promise<void>): void {
    work.catch((error: unknown) => {
      if (this.#control.signal.aborted) return;
      const event: HarnessEvent = { type: 'turn.failed', error: String(error) };
      this.#queue.push(event);
    });
  }

  #interrupted(): Promise<never> {
    return this.#aborted(this.#control.signal);
  }
  #aborted(signal: AbortSignal): Promise<never> {
    return new Promise((_, reject) => {
      const fail = () => {
        reject(signal.reason instanceof Error ? signal.reason : new Error('stopped'));
      };
      if (signal.aborted) fail();
      else signal.addEventListener('abort', fail, { once: true });
    });
  }
}
