import type { TurnStatus } from '@yoke/contracts';
import { err, ok, type Result } from './result.ts';

export type TurnEvent =
  | 'dispatched'
  | 'first_event'
  | 'approval_required'
  | 'approval_resolved'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled';

const TABLE: Record<TurnStatus, Partial<Record<TurnEvent, TurnStatus>>> = {
  queued: { dispatched: 'dispatched', cancelled: 'cancelled', failed: 'failed' },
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
};

export function nextTurnStatus(from: TurnStatus, event: TurnEvent): Result<TurnStatus> {
  const to = TABLE[from][event];
  return to ? ok(to) : err(`turn cannot handle "${event}" while ${from}`);
}

export const isTurnFinished = (s: TurnStatus): boolean =>
  s === 'completed' || s === 'failed' || s === 'interrupted' || s === 'cancelled';
/** A turn in one of these states means the agent is working, so the machine is not idle. */
export const isTurnActive = (s: TurnStatus): boolean => !isTurnFinished(s) && s !== 'queued';
