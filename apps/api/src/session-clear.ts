import type { ConversationCleared, Session } from '@yoke/contracts';
import { appendEvent, clearConversation, listUnfinishedTurns } from '@yoke/db';
import { clearRefusal } from '@yoke/domain';
import { appendUserAction } from './audit.ts';
import { ApiError } from './http/errors.ts';
import type { Action } from './http/tenant.ts';

/**
 * Lets the agent of a session from `writableSession` start over with the next message. Its machine, files,
 * connections, skills and plugins stay as they are, and so do the messages, for people to read.
 */
export async function clearSession(call: Action, session: Session): Promise<ConversationCleared> {
  const { trx, ctx, now } = call;
  const { id: sessionId } = session;
  const turns = await listUnfinishedTurns(trx, ctx, sessionId);
  const refusal = clearRefusal(
    session.status,
    turns.map(({ status }) => status),
  );
  if (refusal === 'session_closed') {
    throw new ApiError('session_closed', 'the session is archived; reopen it to continue');
  }
  if (refusal === 'turn_unfinished') {
    throw new ApiError('session_busy', 'a turn is queued or running; wait until it ends, or stop it');
  }
  const throughSeq = await clearConversation(trx, ctx, sessionId);
  // Nobody needs a second line below the first.
  if (throughSeq === null) return { cleared: false };
  await appendEvent(trx, ctx, { sessionId, event: { v: 1, type: 'session.cleared', throughSeq } });
  await appendUserAction(
    trx,
    {
      ...ctx,
      action: 'session.clear',
      target: { type: 'session', id: sessionId },
      detail: { throughSeq },
    },
    now,
  );
  return { cleared: true };
}
