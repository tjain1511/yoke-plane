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

/** A message that waits for a turn of its own. */
export interface WaitingMessage extends TurnChoice {
  hasImages: boolean;
  /** A person does not want to wait until the agent is done. */
  hurried: boolean;
}
export interface RunningTurn extends TurnChoice {
  status: TurnStatus;
  /** Its main agent has nothing to do, and something in the background still runs. */
  waiting: boolean;
  stopping: boolean;
}

/**
 * Whether the message goes to the agent in the turn that runs. `later`: once its main agent is free. `never`:
 * only a turn of its own can do what it wants, so the one that runs should not stay open for its commands.
 */
export function joinOf(message: WaitingMessage, turn: RunningTurn): 'now' | 'later' | 'never' {
  const sameChoice =
    message.model === turn.model &&
    message.reasoningEffort === turn.reasoningEffort &&
    message.permissionMode === turn.permissionMode;
  if (!sameChoice || message.hasImages || turn.stopping) return 'never';
  // One that asks for a permission reads nothing else until it has the answer.
  return turn.status === 'running' && (turn.waiting || message.hurried) ? 'now' : 'later';
}
