import type { SessionStatus, TurnStatus } from '@yoke/contracts';
import { isTurnFinished } from './turn.ts';

/** Whether a conversation can be cleared now. A turn would go on with what it knows. */
export function clearRefusal(
  sessionStatus: SessionStatus,
  turns: readonly TurnStatus[],
): 'session_closed' | 'turn_unfinished' | null {
  if (sessionStatus !== 'open') return 'session_closed';
  return turns.some((status) => !isTurnFinished(status)) ? 'turn_unfinished' : null;
}
