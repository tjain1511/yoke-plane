import type { TurnChoice, TurnStatus } from '@yoke/contracts';
import { err, ok, type Result } from './result.ts';

export type TurnEvent =
  | 'dispatched'
  | 'first_event'
  | 'approval_required'
  | 'approval_resolved'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled'
  | 'joined';

const TABLE: Record<TurnStatus, Partial<Record<TurnEvent, TurnStatus>>> = {
  queued: { dispatched: 'dispatched', cancelled: 'cancelled', failed: 'failed', joined: 'joined' },
  dispatched: {
    first_event: 'running',
    completed: 'completed',
    failed: 'failed',
    interrupted: 'interrupted',
  },
  running: {
    approval_required: 'awaiting_approval',
    completed: 'completed',
    failed: 'failed',
    interrupted: 'interrupted',
  },
  awaiting_approval: {
    approval_resolved: 'running',
    // A second approval may arrive before the first is answered.
    approval_required: 'awaiting_approval',
    failed: 'failed',
    interrupted: 'interrupted',
  },
  completed: {},
  failed: {},
  interrupted: {},
  cancelled: {},
  joined: {},
};

export function nextTurnStatus(from: TurnStatus, event: TurnEvent): Result<TurnStatus> {
  const to = TABLE[from][event];
  return to ? ok(to) : err(`turn cannot handle "${event}" while ${from}`);
}

const FINISHED: ReadonlySet<TurnStatus> = new Set([
  'completed',
  'failed',
  'interrupted',
  'cancelled',
  'joined',
]);
export const isTurnFinished = (s: TurnStatus): boolean => FINISHED.has(s);
/** A turn in one of these states means the agent is working, so the machine is not idle. */
export const isTurnActive = (s: TurnStatus): boolean => !isTurnFinished(s) && s !== 'queued';

/** A message that waits while a turn runs. */
export interface WaitingMessage extends TurnChoice {
  /** A person does not want to wait until the agent is done. */
  hurried: boolean;
}
/** The turn that runs, with what its main agent uses now: that of the last message it was given. */
export interface RunningTurn extends TurnChoice {
  status: TurnStatus;
  /** Its main agent has nothing to do, and something in the background still runs. */
  waiting: boolean;
  stopping: boolean;
}

export const isSameChoice = (a: TurnChoice, b: TurnChoice): boolean =>
  a.model === b.model && a.reasoningEffort === b.reasoningEffort && a.permissionMode === b.permissionMode;

/**
 * Whether the message goes to the agent now, in the turn that runs, or once its main agent is free. What runs
 * in the background never holds a message up, and no message ends it (ADR 0051).
 */
export function joinOf(message: WaitingMessage, turn: RunningTurn): 'now' | 'later' {
  if (turn.stopping) return 'later';
  // Only something in the background can be asking for a permission then.
  if (turn.waiting) return 'now';
  // One that asks for a permission reads nothing else until it has the answer, and one at work keeps its model.
  return turn.status === 'running' && message.hurried && isSameChoice(message, turn) ? 'now' : 'later';
}
