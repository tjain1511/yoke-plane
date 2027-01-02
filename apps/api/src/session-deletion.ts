import type { SessionsDeleting } from '@yoke/contracts';
import { type DeletableSession, enqueueJob, hideSession, lockDeletableSession } from '@yoke/db';
import {
  allows,
  canAccessSession,
  canDeleteSession,
  isSessionVisible,
  nextDeletionStatus,
} from '@yoke/domain';
import { appendUserAction } from './audit.ts';
import { ApiError, notFound } from './http/errors.ts';
import { type Action, requirePermission } from './http/tenant.ts';
import { raiseSessionEnded } from './session-end.ts';

type Refusal = SessionsDeleting['refused'][number]['code'];

/** What the caller lacks: to delete their own sessions, or those of others. */
const permissionFor = (call: Action, session: DeletableSession) =>
  session.ownerUserId === call.ctx.userId ? 'session.delete' : 'session.delete_all';

/** Null when the caller may delete it. One that they may not see looks like one that does not exist. */
function refusalFor(call: Action, session: DeletableSession | undefined): Refusal | null {
  if (!session) return 'not_found';
  if (canDeleteSession(call.ctx, session)) return null;
  const isSeen = isSessionVisible(session.status) && canAccessSession(call.ctx, session, false);
  return isSeen ? 'forbidden' : 'not_found';
}

/**
 * Takes a session away from everybody and leaves the rest to a job: its machines are destroyed first, then
 * what was said and made in it is deleted. Hold its lock. Repeating it changes nothing.
 */
async function beginDeletion({ trx, ctx, now }: Action, session: DeletableSession): Promise<void> {
  const { id: sessionId, status } = session;
  const next = nextDeletionStatus(status, 'delete');
  if (!next.ok) return;
  await hideSession(trx, ctx, { sessionId, status: next.value, now });
  if (status === 'open') await raiseSessionEnded(trx, ctx, sessionId);
  await enqueueJob(trx, ctx, { kind: 'session.delete', key: sessionId, payload: { sessionId }, runAt: now });
  const target = { type: 'session', id: sessionId };
  const detail = { ownerUserId: session.ownerUserId, projectId: session.projectId };
  await appendUserAction(trx, { ...ctx, action: 'session.delete', target, detail }, now);
}

export async function deleteSession(call: Action, sessionId: string): Promise<SessionsDeleting> {
  const session = await lockDeletableSession(call.trx, call.ctx, sessionId);
  const refusal = refusalFor(call, session);
  if (!session || refusal === 'not_found') {
    if (!session) throw notFound('session');
    const permission = permissionFor(call, session);
    throw notFound('session', { permission, targetType: 'session', targetId: sessionId });
  }
  if (refusal) {
    const permission = permissionFor(call, session);
    requirePermission(call, permission, { type: 'session', id: sessionId });
    throw new ApiError('forbidden', 'this session cannot be deleted by you');
  }
  await beginDeletion(call, session);
  return { deleting: [sessionId], refused: [] };
}

/** Each for itself: one that the caller may not delete does not keep the others. */
export async function deleteSessions(call: Action, sessionIds: readonly string[]): Promise<SessionsDeleting> {
  const { trx, ctx, now } = call;
  if (!allows(ctx, 'session.delete_all')) requirePermission(call, 'session.delete');
  const answer: SessionsDeleting = { deleting: [], refused: [] };
  // In one order, so that two requests for the same sessions wait for each other instead of deadlocking.
  for (const sessionId of [...new Set(sessionIds.map((id) => id.toLowerCase()))].sort()) {
    const session = await lockDeletableSession(trx, ctx, sessionId);
    const code = refusalFor(call, session);
    if (session && !code) {
      await beginDeletion(call, session);
      answer.deleting.push(sessionId);
      continue;
    }
    answer.refused.push({ sessionId, code: code ?? 'not_found' });
    if (!session) continue;
    const target = { type: 'session', id: sessionId };
    const detail = { permission: permissionFor(call, session), role: ctx.role };
    await appendUserAction(
      trx,
      { ...ctx, action: 'permission.denied', target, outcome: 'denied', detail },
      now,
    );
  }
  return answer;
}
