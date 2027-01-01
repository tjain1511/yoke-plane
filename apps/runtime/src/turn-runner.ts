import type { HarnessEvent, HarnessKind, PluginPackage, SkillPackage, TurnStart } from '@yoke/contracts';
import {
  INTERRUPTED,
  type HarnessAdapter,
  type RenewConnector,
  type TurnControl,
  type TurnImage,
} from '@yoke/harness-adapters';
import type { Logger } from 'pino';

export interface RunTurnOptions {
  start: TurnStart;
  workdir: string;
  /** Where the harness keeps what is its own, when that is not `workdir`. */
  stateDir?: string;
  /** Variables for the harness that are no secret. */
  env?: Readonly<Record<string, string>>;
  /** Commands of the platform for the agent. */
  toolPath?: readonly string[];
  /** What the agent is told in front of the message. */
  note?: string;
  /** The images of the message, in files. */
  images?: readonly TurnImage[];
  skills?: readonly SkillPackage[];
  plugins?: readonly PluginPackage[];
  /** Another access to one of the connectors of `start`. */
  renewConnector?: RenewConnector;
  control: TurnControl;
  getAdapter: (kind: HarnessKind) => HarnessAdapter;
  /** Resolves when the turn may continue, which is later if the spool is full. */
  emit: (event: HarnessEvent) => Promise<void>;
  /** How long an adapter may take to end an interrupted turn itself. */
  interruptGraceMs: number;
  log: Logger;
}

/**
 * Runs one turn and emits exactly one closing event, whatever the adapter does. It never rejects
 * because of the adapter.
 */
export async function runTurn(options: RunTurnOptions): Promise<void> {
  const { start, workdir, stateDir = workdir, env, toolPath, note, images } = options;
  const { skills = [], plugins = [], control, getAdapter, renewConnector } = options;
  const { emit, interruptGraceMs, log } = options;
  let graceTimer: NodeJS.Timeout | undefined;
  const overdue = new Promise<never>((_, reject) => {
    control.signal.addEventListener(
      'abort',
      () => {
        graceTimer = setTimeout(() => {
          reject(new Error('the harness did not stop in time'));
        }, interruptGraceMs);
      },
      { once: true },
    );
  });
  overdue.catch(() => undefined);

  let events: AsyncIterator<HarnessEvent> | undefined;
  let closing: HarnessEvent = { type: 'turn.failed', error: 'the harness ended without a result' };
  try {
    const adapter = getAdapter(start.harness);
    const { turnId, harnessSessionId, toolRules, gatewayUrl, secretEnv, input, restore } = start;
    // Missing from a control plane that does not know of models and modes.
    const { model = null, reasoningEffort = null, permissionMode = 'ask' } = start;
    const context = {
      ...{ turnId, harnessSessionId, toolRules, gatewayUrl, secretEnv },
      ...{ model, reasoningEffort, permissionMode, workdir, stateDir },
      ...{ skills, plugins },
      ...(start.servers && { servers: start.servers }),
      ...(start.connectors && { connectors: start.connectors }),
      ...(env && { env }),
      ...(toolPath && { toolPath }),
    };
    await Promise.race([adapter.prepare(context), overdue]);
    control.signal.throwIfAborted();
    const turn = {
      ...{ ...context, input, restore, ...(images && { images }), ...(note !== undefined && { note }) },
      ...(renewConnector && { renewConnector }),
    };
    events = adapter.run(turn, control)[Symbol.asyncIterator]();
    for (;;) {
      const next = await Promise.race([events.next(), overdue]);
      if (next.done) break;
      if (next.value.type === 'turn.completed' || next.value.type === 'turn.failed') {
        closing = next.value;
        break;
      }
      await emit(next.value);
    }
  } catch (error) {
    log.warn({ err: error }, 'turn ended with an error');
    closing = { type: 'turn.failed', error: error instanceof Error ? error.message : 'unknown error' };
  } finally {
    clearTimeout(graceTimer);
  }
  if (control.signal.aborted && closing.type === 'turn.failed') {
    closing = { type: 'turn.failed', error: INTERRUPTED };
  }
  // Lets the adapter release what it holds. Not awaited: a stuck adapter would hold up the turn.
  events?.return?.().catch((error: unknown) => {
    log.warn({ err: error }, 'harness cleanup failed');
  });
  await emit(closing);
}
