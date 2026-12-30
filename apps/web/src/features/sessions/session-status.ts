import type { MachineView, SessionState } from '@yoke/contracts';
import { type SessionStatus, sessionStatus } from '@yoke/ui';
import { describeEnd } from '../../lib/end-reasons.ts';

const REASON_LENGTH = 160;

/** One line, however much the harness wrote. */
function inWords(reason: string | null): string | null {
  if (reason === null) return null;
  const text = describeEnd(reason)?.label ?? reason.replace(/\s+/g, ' ').trim();
  return text.length > REASON_LENGTH ? `${text.slice(0, REASON_LENGTH)}…` : text;
}

/** The one status that a session shows, with why it failed. */
export function statusOf(
  { machine }: { machine: Pick<MachineView, 'status' | 'failure'> | null },
  state: SessionState | null,
  turnFailure: string | null,
): SessionStatus {
  const reason = state === 'failed' ? turnFailure : (machine?.failure ?? null);
  return sessionStatus({ state, machine, reason: inWords(reason) });
}
