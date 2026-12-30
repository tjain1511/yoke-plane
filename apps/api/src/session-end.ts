import type { Session } from '@yoke/contracts';
import {
  appendEvent,
  enqueueJob,
  getCurrentMachine,
  listUnfinishedTurns,
  newId,
  raiseEvent,
  type TenantScope,
  type Trx,
  updateSession,
} from '@yoke/db';
import { isLiveMachine } from '@yoke/domain';
import { notFound } from './http/errors.ts';
import { cancelQueuedTurn } from './turns.ts';

/** Tells subscribers that a session was archived, however that happened. */
export const raiseSessionEnded = (trx: Trx, tenant: TenantScope, sessionId: string): Promise<void> =>
  raiseEvent(trx, tenant, {
    eventId: newId(),
    type: 'session.ended',
    sessionId,
    describe: () => Promise.resolve({}),
  });

/**
 * Archives a session whose row is locked and asks for its machine to be destroyed. The conversation
 * stays. `reason` is what the audit log and the usual way of destroying machines call it.
 */
export async function endSession(
  trx: Trx,
  tenant: TenantScope,
  before: Session,
  reason: 'user_ended' | 'user_removed',
  now: Date,
): Promise<{ session: Session; machineId: string | null }> {
  const session = await updateSession(trx, tenant, before.id, { status: 'archived' });
  if (!session) throw notFound('session');
  for (const turn of await listUnfinishedTurns(trx, tenant, session.id)) {
    if (turn.status === 'queued') await cancelQueuedTurn(trx, tenant, turn, reason, now);
  }
  const machine = await getCurrentMachine(trx, tenant, session.id);
  const live = machine !== undefined && isLiveMachine(machine.status);
  if (live && machine.status !== 'destroying') {
    await enqueueJob(trx, tenant, {
      kind: 'vm.destroy',
      key: machine.id,
      payload: { machineId: machine.id, reason },
      runAt: now,
    });
  }
  if (before.status !== session.status) {
    await appendEvent(trx, tenant, {
      sessionId: session.id,
      event: { v: 1, type: 'session.updated', session },
    });
    await raiseSessionEnded(trx, tenant, session.id);
  }
  return { session, machineId: live ? machine.id : null };
}
