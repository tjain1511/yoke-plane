import {
  getCurrentMachine,
  lockSession,
  type Machine,
  type TenantScope,
  type Trx,
  withTenant,
} from '@yoke/db';
import { isLiveMachine } from '@yoke/domain';
import type { JobPayload } from '../jobs/kinds.ts';
import type { JobOutcome } from '../jobs/runner.ts';
import { enqueueBootTimeout } from './boot-timeout.ts';
import type { ControllerDeps } from './deps.ts';
import { isBudgetUsedUp, refuseForBudget, requestMachine, type Step, take } from './dispatch.ts';
import { applyMachineEvent, auditMachine, beginDestroy, isExpired } from './transitions.ts';

/** Nobody waits with a turn, so a start that fails is not tried again: the person sees it, and may ask. */
const FIRST_TRY = 1;

/**
 * `session.wake`: gives a session a running machine although no turn waits for one. It takes the same steps
 * as `turn.dispatch`, and both may run at once: the lock of the session decides who wakes the machine, and
 * waking it twice does no harm.
 */
export async function wakeSession(
  deps: ControllerDeps,
  tenant: TenantScope,
  payload: JobPayload<'session.wake'>,
): Promise<JobOutcome> {
  const { requestId } = payload;
  const step = await withTenant(deps.db, tenant, (trx) => decide(trx, deps, tenant, payload));
  return take(deps, tenant, step, { bootAttempt: FIRST_TRY, ...(requestId !== undefined && { requestId }) });
}

async function decide(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  { sessionId, startAfter }: JobPayload<'session.wake'>,
): Promise<Step> {
  const session = await lockSession(trx, tenant, sessionId);
  if (session?.status !== 'open') return { do: 'nothing' };
  const machine = await getCurrentMachine(trx, tenant, sessionId);
  // One that is newer came after the request, and is what was asked for, whatever became of it.
  const mayStart = startAfter !== null && (machine?.generation ?? 0) <= startAfter;
  if (!machine || !isLiveMachine(machine.status) || machine.supersededAt !== null) {
    return mayStart ? requestMachine(trx, deps, tenant, sessionId) : { do: 'nothing' };
  }
  if (isExpired(deps, machine)) {
    const ending = await beginDestroy(trx, deps, tenant, machine, 'expired', { keepQueued: true });
    return mayStart ? { do: 'wait', machine: ending } : { do: 'nothing' };
  }
  switch (machine.status) {
    case 'requested':
    case 'provisioning':
      // An earlier run of this job made it, or the turn that did goes on with it itself.
      return startAfter === null ? { do: 'nothing' } : { do: 'provision', machine };
    case 'paused':
      return wake(trx, deps, tenant, machine);
    case 'resuming':
      return { do: 'resume', machine };
    case 'pausing':
      return { do: 'wait', machine };
    case 'destroying':
      return mayStart ? { do: 'wait', machine } : { do: 'nothing' };
    default:
      return { do: 'nothing' };
  }
}

async function wake(trx: Trx, deps: ControllerDeps, tenant: TenantScope, machine: Machine): Promise<Step> {
  if (await isBudgetUsedUp(trx, deps, tenant)) return refuseForBudget(trx, deps, tenant, machine.sessionId);
  const resuming = await applyMachineEvent(trx, deps, tenant, machine, 'wake');
  await auditMachine(trx, deps, tenant, machine, 'machine.resumed', { reason: 'user' });
  await enqueueBootTimeout(trx, deps, tenant, resuming, FIRST_TRY);
  return { do: 'resume', machine: resuming };
}

/** The last try failed. The provider may have made something, which is torn down. A turn has a job of its own. */
export async function abandonWake(
  deps: ControllerDeps,
  tenant: TenantScope,
  { sessionId }: JobPayload<'session.wake'>,
): Promise<void> {
  await withTenant(deps.db, tenant, async (trx) => {
    if (!(await lockSession(trx, tenant, sessionId))) return;
    const machine = await getCurrentMachine(trx, tenant, sessionId);
    if (machine?.status === 'requested' || machine?.status === 'provisioning') {
      await beginDestroy(trx, deps, tenant, machine, 'provision_failed');
    }
  });
}
