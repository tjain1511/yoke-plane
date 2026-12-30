import type { MachineStatus, SessionStatus, TurnStatus } from '@yoke/contracts';
import { isLiveMachine, nextMachineStatus } from './machine.ts';
import { err, ok, type Result } from './result.ts';
import { isTurnFinished } from './turn.ts';

export interface MoveRequest {
  sessionStatus: SessionStatus;
  /** Those of the session that are not over. */
  turns: readonly TurnStatus[];
  /** Of its newest machine. Null when it never had one. */
  machine: MachineStatus | null;
  /** Provider profile IDs. */
  from: string;
  to: string;
}

export type MoveRefusal = 'session_closed' | 'turn_unfinished' | 'same_profile';

/** What a move does to the machine that the session has. */
export interface MovePlan {
  /** Its next status. Null: there is nothing to tear down. */
  machine: MachineStatus | null;
}

/**
 * Whether a session can go on at another provider profile, and what becomes of its machine. The new one
 * starts with the next message, as after any other end of a machine. Whether the profile suits the
 * session is for `profileProblem`.
 */
export function planMove({
  sessionStatus,
  turns,
  machine,
  from,
  to,
}: MoveRequest): Result<MovePlan, MoveRefusal> {
  if (sessionStatus !== 'open') return err('session_closed');
  if (turns.some((status) => !isTurnFinished(status))) return err('turn_unfinished');
  if (from === to) return err('same_profile');
  if (machine === null || !isLiveMachine(machine)) return ok({ machine: null });
  // Already on its way out: the session only stops waiting for it.
  if (machine === 'destroying') return ok({ machine });
  const next = nextMachineStatus(machine, 'end');
  // Every live machine can be ended.
  if (!next.ok) throw new Error(next.error);
  return ok({ machine: next.value });
}
