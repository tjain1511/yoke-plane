import {
  appendAudit,
  getMachine,
  listLiveMachineIds,
  listUnfinishedTurns,
  lockDeletableSession,
  purgeSession,
  type TenantScope,
  withTenant,
} from '@yoke/db';
import { nextDeletionStatus } from '@yoke/domain';
import type { JobPayload } from '../jobs/kinds.ts';
import { DONE, type JobOutcome } from '../jobs/runner.ts';
import { type ControllerDeps, secondsAfter, secondsBetween } from './deps.ts';
import { beginDestroy, endTurns } from './transitions.ts';

/** How long to wait for a provider before looking again: a tenth of the time it took already. */
const MIN_WAIT_SECONDS = 2;
const MAX_WAIT_SECONDS = 60;

/**
 * `session.delete`: destroys every machine of a session that somebody deleted, and then what was said and made
 * in it. The machines go by the same job as all others, which is repeated until the provider shows nothing.
 * Until then the content stays, so that nothing is forgotten that still costs something.
 */
export async function deleteSession(
  deps: ControllerDeps,
  tenant: TenantScope,
  { sessionId }: JobPayload<'session.delete'>,
): Promise<JobOutcome> {
  return withTenant(deps.db, tenant, async (trx): Promise<JobOutcome> => {
    const now = deps.clock.now();
    const session = await lockDeletableSession(trx, tenant, sessionId);
    const next = session && nextDeletionStatus(session.status, 'purge');
    if (!session || !next?.ok) return DONE;

    for (const machineId of await listLiveMachineIds(trx, tenant, sessionId)) {
      const machine = await getMachine(trx, tenant, machineId);
      if (machine) await beginDestroy(trx, deps, tenant, machine, 'session_deleted');
    }
    // Those that never had a machine, or whose machine was on its way out already.
    const turns = await listUnfinishedTurns(trx, tenant, sessionId);
    await endTurns(trx, deps, tenant, turns, { how: 'interrupt', error: 'user_ended' });

    if ((await listLiveMachineIds(trx, tenant, sessionId)).length > 0) {
      const waited = secondsBetween(session.deletionRequestedAt ?? now, now);
      const wait = Math.min(Math.max(waited / 10, MIN_WAIT_SECONDS), MAX_WAIT_SECONDS);
      return { status: 'defer', runAt: secondsAfter(now, wait), reason: 'a machine is being destroyed' };
    }
    await purgeSession(trx, tenant, { sessionId, status: next.value, now });
    await appendAudit(trx, tenant, {
      at: now,
      actorUserId: null,
      actorKind: 'system',
      action: 'session.deleted',
      targetType: 'session',
      targetId: sessionId,
      outcome: 'ok',
      detail: {},
    });
    return DONE;
  });
}
