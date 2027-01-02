import { execFile } from 'node:child_process';
import { isDeepStrictEqual, promisify, stripVTControlCharacters } from 'node:util';
import {
  type AgentChoice,
  COMPACT_COMMAND,
  compactCommand,
  type Compaction,
  type HarnessEvent,
} from '@yoke/contracts';
import type { TurnInput } from '../adapter.ts';
import { cleanEnv, pathWith } from '../clean-env.ts';
import { INTERRUPTED, type LateMessage, TurnInterruptedError, type TurnControl } from '../control.ts';
import { ChildCommands } from './child-commands.ts';
import { EventQueue } from './event-queue.ts';
import { HookRelay } from './hook-relay.ts';
import { PluginHooks } from './hooks.ts';
import { harnessHome, removeHomeFiles, writeHomeFiles, type HomeFile } from './home.ts';
import type { JsonObject } from './json-lines.ts';
import type { CliHarnessOptions } from './options.ts';
import { RunningActivities } from './running-activities.ts';
import { nativeEvents, usedCommand } from './plugins.ts';
import { CliProcess, type CliExit } from './process.ts';
import { SecretFilter, type LoginIdentifiers } from './redaction.ts';
import { type SkillFormat, SkillReader } from './skills.ts';
import { TurnOutput, type Outcome, type ToolCall, type Verdict } from './turn-output.ts';
import { HarnessNotInstalledError, type CliName } from './version.ts';

/** Events that may wait for the consumer before the CLI's output is no longer read. */
const MAX_WAITING_EVENTS = 500;
const ERROR_DETAIL_CHARS = 500;
const ASIDE_TIMEOUT_MS = 30_000;
const execute = promisify(execFile);

/** What the main agent comes to when it alone was stopped. */
export const PAUSED: Outcome = { ok: false, error: INTERRUPTED };

/** How a harness is signed in for one turn. */
export interface Login {
  /** Environment for the CLI, from the turn's `secretEnv`. */
  env: Record<string, string>;
  /** Files the CLI can only read its login from. They exist while the turn runs. */
  files: readonly HomeFile[];
}

export interface TurnIo {
  readonly output: TurnOutput;
  /** Subagents and commands in the background. Also ends the turn once the main agent is done. */
  readonly activities: RunningActivities;
  /** The harness has shortened the conversation of the main agent, by itself or because it was asked to. */
  compacted(compaction: Compaction): void;
  send(message: JsonObject): void;
  endInput(): void;
  signal(signal: NodeJS.Signals): void;
  /** Ends the turn, and everything that runs in it. Only the first call counts. */
  finish(outcome: Outcome): void;
  /** What ends one command that the CLI runs, when it can be found. Linux only. */
  findCommand(line: string): (() => void) | undefined;
  /** Runs the same program beside the turn, signed in as it is, and gives its output. Ends with the turn. */
  ask(args: readonly string[]): Promise<string>;
  /** Runs work that may wait for an approval. A failure ends the turn; an interrupt does not. */
  background(work: () => Promise<void>): void;
}

/** One harness's protocol during one turn. */
export interface TurnProtocol {
  onMessage(message: JsonObject): void;
  /** Asks the CLI to stop. If it does not confirm in time it is ended. */
  interrupt(): void;
  /**
   * Gives the main agent a message while the turn runs. Calls `taken` once the CLI has it. With `choice` when
   * that is another one than before.
   */
  message?(message: LateMessage, taken: () => void): void;
  /** The same for one of the agents that were started with `takesMessages`. */
  messageActivity?(activityId: string, text: string): void;
  /** Decides about a call before the CLI does, for a harness with `relayHook`. */
  authorize?(input: JsonObject): Promise<Verdict>;
  /** Stops the main agent alone. Followed by `activities.answered` with `PAUSED`. */
  pause?(): void;
  /** The turn is over. For timers of its own. */
  close?(): void;
}

/** What is known about a turn before anything can go wrong with it. */
export interface CliHome {
  kind: string;
  /** What `prepare` wrote for this turn. The address of the gateway in it carries the turn's token. */
  configFile: string;
  identifiers?: LoginIdentifiers;
  /** Whether a call of a built-in tool changes nothing, for the plan mode. */
  reads: (call: ToolCall) => boolean;
  skills: SkillFormat;
  /** The variables that it has its login in. Hooks and servers of plugins do not get them. */
  loginVariables: readonly string[];
  /** For a harness whose hooks are commands: answers those of the turn's plugins. */
  relayHook?: (
    event: string,
    input: JsonObject,
    hooks: PluginHooks,
    /** Whether a call that no hook of a plugin holds back may run. */
    authorize: (input: JsonObject) => Promise<Verdict>,
  ) => Promise<JsonObject>;
  /** It has a hook before each tool, also without a plugin. */
  relaysCalls?: boolean;
  /** Called once the CLI has exited. Takes away what the turn needed and nothing after it may have. */
  cleanUp?: () => Promise<void>;
  /** It can be told what a summary should keep. Without it `/compact` takes nothing after it. */
  compactsAsTold?: boolean;
  /** The secrets in the access to a connector. */
  secretsOf?: (credential: string) => readonly string[];
}

/** What is known once the hooks before the message have run. */
export interface CliInput {
  /** The message, with all that goes in front of it. */
  text: string;
  /**
   * The message is `/compact`: the harness is to shorten the conversation in the way that it documents. `text` is
   * then the command and what the summary should keep, with nothing in front of it.
   */
  compact: boolean;
  hooks: PluginHooks;
}

export interface CliTurn {
  name: CliName;
  args: readonly string[];
  login: Login;
  /** Called once, right after the CLI started. */
  connect(io: TurnIo): TurnProtocol;
}

/**
 * The message for the harness. Restored history goes in front of a new harness session's first one, and
 * what the agent should know about its machine right before the message.
 */
export const turnText = (
  {
    input,
    note,
    restore,
    harnessSessionId,
  }: Pick<TurnInput, 'input' | 'note' | 'restore' | 'harnessSessionId'>,
  /** What plugins have to say before it. */
  context: readonly string[] = [],
): string =>
  [restore && harnessSessionId === null ? restore.text : undefined, note, ...context, input]
    .filter((part) => part !== undefined)
    .join('\n\n');

export const NOTHING_TO_COMPACT =
  'There is nothing to compact: the agent has no conversation on this machine yet.';

/** What a harness gets of `/compact`. Hooks, notes and the restored history wait for the next message. */
function compactText({ instructions }: { instructions: string }, turn: TurnInput, asTold: boolean): string {
  if (turn.harnessSessionId === null) throw new Error(NOTHING_TO_COMPACT);
  if (instructions !== '' && !asTold) {
    throw new Error('This harness takes no instructions for compacting. Send /compact alone.');
  }
  return `${COMPACT_COMMAND} ${instructions}`.trim();
}

/** A harness may run commands in a login shell, which makes its PATH anew and then reads this. */
const profileWith = (toolPath: readonly string[]): HomeFile => {
  const quoted = toolPath.map((path) => `'${path.replaceAll("'", `'\\''`)}'`).join(':');
  return { path: '.profile', content: `PATH=${quoted}:"$PATH"\nexport PATH\n` };
};

/**
 * Runs one turn of a vendor CLI. The last event is always its only `turn.completed` or `turn.failed`,
 * and it comes after the CLI has exited and the files with its login and the gateway's token are gone.
 */
export async function* runCliTurn(
  turn: TurnInput,
  control: TurnControl,
  options: CliHarnessOptions,
  {
    kind,
    configFile,
    identifiers = {},
    reads,
    skills,
    loginVariables,
    relayHook,
    relaysCalls,
    cleanUp,
    compactsAsTold = false,
    secretsOf = () => [],
  }: CliHome,
  prepareTurn: (input: CliInput) => CliTurn | Promise<CliTurn>,
): AsyncGenerator<HarnessEvent> {
  const queue = new EventQueue();
  const access = (turn.connectors ?? []).flatMap(({ credential }) => credential ?? []);
  const secrets = new SecretFilter(turn.secretEnv, identifiers, access.flatMap(secretsOf));
  const output = new TurnOutput(turn, control, queue, secrets, reads, new SkillReader(turn, skills));
  const end: { event?: HarnessEvent } = {};
  const finish = (result: Outcome) => {
    if (end.event) return;
    end.event = output.close(control.signal.aborted ? { ok: false, error: INTERRUPTED } : result);
    queue.close();
  };
  const fail = (error: unknown) => {
    finish({ ok: false, error: error instanceof Error ? error.message : 'unknown error' });
  };

  const activities = new RunningActivities(output, finish, {
    followUpMs: options.followUpMs ?? 3_000,
    outputMs: options.outputMs ?? 2_000,
  });
  const hooks = new PluginHooks(turn, {
    ...{ kind, login: loginVariables, baseEnv: options.baseEnv, signal: control.signal },
    report: (run) => {
      output.hookRan(run);
    },
  });
  let relay: HookRelay | undefined;
  let child: CliProcess | undefined;
  let protocol: TurnProtocol | undefined;
  const asides = new AbortController();
  let forceTimer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const home = harnessHome(turn, kind);
  let files: readonly HomeFile[] = [];
  try {
    control.signal.throwIfAborted();
    const asked = compactCommand(turn.input);
    const messageText = async () => {
      const used = usedCommand(turn.input, turn, kind);
      if (used) output.commandUsed(used.command);
      const context = await hooks.beforeMessage(turn.input);
      return turnText({ ...turn, input: used?.text ?? turn.input }, context);
    };
    const text = asked ? compactText(asked, turn, compactsAsTold) : await messageText();
    const cli = await prepareTurn({ text, compact: asked !== undefined, hooks });
    if (relayHook && (relaysCalls || nativeEvents(turn).length > 0)) {
      const authorize = (input: JsonObject): Promise<Verdict> =>
        protocol?.authorize?.(input) ?? Promise.resolve({ allow: true });
      relay = await HookRelay.start(home, (event, input) => relayHook(event, input, hooks, authorize));
    }
    files = cli.login.files;
    const { toolPath = [] } = turn;
    await writeHomeFiles(home, toolPath.length > 0 ? [...files, profileWith(toolPath)] : files);

    const [command, ...leading] = options.command ?? [cli.name.binary];
    const env: Record<string, string> = {
      ...cleanEnv(options.baseEnv ?? process.env, { ...turn.env, ...cli.login.env }),
      HOME: home,
    };
    if (toolPath.length > 0) env['PATH'] = pathWith(toolPath, env['PATH']);
    const started = new CliProcess({
      command,
      args: [...leading, ...cli.args],
      cwd: turn.workdir,
      env,
    });
    child = started;
    let commands: ChildCommands | undefined;
    const connected = cli.connect({
      output,
      activities,
      finish,
      compacted: (compaction) => {
        output.compacted(compaction);
        // The next message tells the agent again what it was told at its start.
        void hooks.compacted();
      },
      send: (message) => {
        started.send(message);
      },
      endInput: () => {
        started.endInput();
      },
      signal: (signal) => {
        started.signal(signal);
      },
      findCommand: (line) => {
        if (started.pid === undefined) return undefined;
        commands ??= new ChildCommands(started.pid);
        return commands.claim(line);
      },
      ask: async (args) => {
        const limits = { signal: asides.signal, killSignal: 'SIGKILL', timeout: ASIDE_TIMEOUT_MS } as const;
        const { stdout } = await execute(command, [...leading, ...args], { cwd: home, env, ...limits });
        return stdout;
      },
      background: (work) => {
        work().catch((error: unknown) => {
          if (!(error instanceof TurnInterruptedError)) fail(error);
        });
      },
    });

    protocol = connected;
    control.onRequest(activities);
    let chosen = agentChoice(turn);
    control.onMessage({
      sendMessage: ({ id, text: body, images = [], choice }) => {
        const key = `message ${id}`;
        // Whatever it is about to answer, this comes after it.
        activities.expectFollowUp(key);
        void (async () => {
          const extra = await hooks.beforeLateMessage(body);
          if (end.event) return;
          if (extra === undefined) {
            // In a turn of its own it is refused, which says so.
            activities.followedUp(key);
            return;
          }
          const command = usedCommand(body, turn, kind);
          if (command) output.commandUsed(command.command);
          const text = [...extra, command?.text ?? body].join('\n\n');
          activities.working();
          const isNew = choice !== undefined && !isDeepStrictEqual(agentChoice(choice), chosen);
          if (isNew) {
            chosen = agentChoice(choice);
            output.choose(chosen);
          }
          connected.message?.({ id, text, images, ...(isNew && { choice: chosen }) }, () => {
            output.messageTaken(id);
            // It may have answered what came before in the meantime.
            activities.working();
            activities.followedUp(key);
          });
        })().catch(fail);
      },
      messageActivity: (activityId, { text: body }) => {
        if (activities.has(activityId)) connected.messageActivity?.(activityId, body);
      },
      pause: () => {
        connected.pause?.();
      },
    });
    onAbort = () => {
      connected.interrupt();
      forceTimer = setTimeout(() => {
        finish({ ok: false, error: INTERRUPTED });
      }, options.interruptGraceMs ?? 1_500);
    };
    if (control.signal.aborted) onAbort();
    else control.signal.addEventListener('abort', onAbort, { once: true });

    const reading = (async () => {
      for await (const message of started.messages()) {
        // Still read after the end, so the CLI never blocks on a full pipe while it exits.
        if (end.event) continue;
        connected.onMessage(message);
        await queue.room(MAX_WAITING_EVENTS);
      }
    })();
    reading.catch(fail);
    void started.exited.then(async (exit) => {
      // A helper process may keep the output open, so the rest is not awaited for long.
      await Promise.race([reading.catch(() => undefined), delay(500)]);
      finish({ ok: false, error: exitError(cli.name, exit, secrets.text(started.stderr)) });
    });

    yield* queue.drain();
  } catch (error) {
    fail(error);
  } finally {
    clearTimeout(forceTimer);
    asides.abort();
    protocol?.close?.();
    hooks.close();
    activities.close();
    if (onAbort) control.signal.removeEventListener('abort', onAbort);
    // Unblocks the reader if the consumer stopped early.
    finish({ ok: false, error: 'the turn was abandoned' });
    try {
      const exitGraceMs = control.signal.aborted ? 500 : (options.exitGraceMs ?? 5_000);
      await child?.stop(exitGraceMs, options.killGraceMs ?? 1_000);
    } finally {
      await relay?.stop();
      // Whatever happens, no login is left behind.
      await removeHomeFiles(home, [{ path: configFile }, ...files]);
      await cleanUp?.();
    }
  }
  // Anything still queued when preparing the turn failed.
  yield* queue.drain();
  if (end.event) yield end.event;
}

/** Only that of all there is in `from`. */
const agentChoice = ({ model, reasoningEffort, permissionMode, toolRules }: AgentChoice): AgentChoice => ({
  ...{ model, reasoningEffort, permissionMode, toolRules },
});

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });

function exitError(name: CliName, exit: CliExit, stderr: string): string {
  if (exit.startError?.code === 'ENOENT') return new HarnessNotInstalledError(name).message;
  if (exit.startError) return `${name.label} could not be started: ${exit.startError.message}`;
  const how = exit.signal ? `signal ${exit.signal}` : `exit code ${String(exit.code)}`;
  const detail = stripVTControlCharacters(stderr).trim().slice(-ERROR_DETAIL_CHARS);
  return `${name.label} ended without a result (${how})${detail && `: ${detail}`}`;
}
