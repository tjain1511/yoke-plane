import { MachineNotFoundError, MachineNotRunningError } from '@yoke/compute-adapters';
import {
  appendAudit,
  createMachineGeneration,
  getCurrentMachine,
  getSessionProviderProfile,
  getTurn,
  listSettingLayers,
  lockSession,
  type Machine,
  notifyRuntimeControl,
  shareProviderProfile,
  sumRunningSeconds,
  type TenantScope,
  type Trx,
  withTenant,
} from '@yoke/db';
import { checkBudget, isLiveMachine, monthOf, resolveSettings } from '@yoke/domain';
import type { JobPayload } from '../jobs/kinds.ts';
import { DONE, type JobOutcome } from '../jobs/runner.ts';
import { enqueueBootTimeout } from './boot-timeout.ts';
import { computeFor, storedRef } from './compute.ts';
import { type ControllerDeps, secondsAfter, secondsBetween } from './deps.ts';
import { provision } from './provision.ts';
import { type BootCause, requestRestart } from './runtime-start.ts';
import {
  appendMachineStatus,
  applyMachineEvent,
  auditMachine,
  beginDestroy,
  endTurns,
  isExpired,
  listQueuedTurns,
  withMachine,
} from './transitions.ts';

export type Step =
  | { do: 'nothing' }
  | { do: 'wait'; machine: Machine }
  | { do: 'provision'; machine: Machine }
  | { do: 'resume'; machine: Machine };

/**
 * `turn.dispatch`: makes sure that a queued turn has a machine. The api sends the turn itself, once
 * the machine's runtime is connected.
 */
export async function dispatchTurn(
  deps: ControllerDeps,
  tenant: TenantScope,
  payload: JobPayload<'turn.dispatch'>,
): Promise<JobOutcome> {
  const step = await withTenant(deps.db, tenant, (trx) => decide(trx, deps, tenant, payload));
  return take(deps, tenant, step, payload);
}

/** Does with the provider what was decided in a transaction before. */
export async function take(
  deps: ControllerDeps,
  tenant: TenantScope,
  step: Step,
  cause: BootCause,
): Promise<JobOutcome> {
  switch (step.do) {
    case 'nothing':
      return DONE;
    case 'wait':
      return waitFor(deps, step.machine);
    case 'provision':
      await provision(deps, tenant, step.machine.id, cause);
      return DONE;
    case 'resume':
      return resume(deps, tenant, step.machine, cause);
  }
}

async function decide(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  { sessionId, turnId, bootAttempt }: JobPayload<'turn.dispatch'>,
): Promise<Step> {
  const session = await lockSession(trx, tenant, sessionId);
  const turn = await getTurn(trx, tenant, turnId);
  if (!session || turn?.status !== 'queued') return { do: 'nothing' };
  if (session.status !== 'open') {
    const queued = await listQueuedTurns(trx, tenant, sessionId);
    await endTurns(trx, deps, tenant, queued, { how: 'interrupt', error: 'user_ended' });
    return { do: 'nothing' };
  }

  const machine = await getCurrentMachine(trx, tenant, sessionId);
  // One that the session gave up is torn down on its own, however long its provider takes.
  if (!machine || !isLiveMachine(machine.status) || machine.supersededAt !== null) {
    return requestMachine(trx, deps, tenant, sessionId);
  }
  if (isExpired(deps, machine)) {
    // The clock has not come round yet. This turn waits for the next machine.
    return {
      do: 'wait',
      machine: await beginDestroy(trx, deps, tenant, machine, 'expired', { keepQueued: true }),
    };
  }
  switch (machine.status) {
    case 'requested':
    case 'provisioning':
      return { do: 'provision', machine };
    case 'running':
      await notifyRuntimeControl(trx, tenant, machine.id);
      return { do: 'nothing' };
    case 'paused': {
      if (await isBudgetUsedUp(trx, deps, tenant)) return refuseForBudget(trx, deps, tenant, sessionId);
      const resuming = await applyMachineEvent(trx, deps, tenant, machine, 'wake');
      await auditMachine(trx, deps, tenant, machine, 'machine.resumed', { reason: 'message' });
      await enqueueBootTimeout(trx, deps, tenant, resuming, bootAttempt);
      return { do: 'resume', machine: resuming };
    }
    case 'resuming':
      return { do: 'resume', machine };
    case 'pausing':
    case 'destroying':
      return { do: 'wait', machine };
    // `vm.start_runtime` starts the runtime, also after its worker died. The api sends the turn when that
    // connects, and the boot timeout covers the rest.
    default:
      return { do: 'nothing' };
  }
}

/** Only asked before a machine starts or wakes up. Those that run keep their own clocks. */
export async function isBudgetUsedUp(trx: Trx, deps: ControllerDeps, tenant: TenantScope): Promise<boolean> {
  const settings = resolveSettings(await listSettingLayers(trx, tenant));
  const budget = settings['budget.monthlyMachineHours'].value;
  if (budget === null) return false;
  const now = deps.clock.now();
  const used = await sumRunningSeconds(trx, tenant, { ...monthOf(now), now });
  return checkBudget(budget, used).exceeded;
}

/** The api refuses new messages by now. These were sent before, or their machine was lost. */
export async function refuseForBudget(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  sessionId: string,
): Promise<Step> {
  const queued = await listQueuedTurns(trx, tenant, sessionId);
  const error =
    'Could not start a machine: the organization has used its machine hours of this month (budget_exceeded)';
  await endTurns(trx, deps, tenant, queued, { how: 'fail', error });
  await appendAudit(trx, tenant, {
    at: deps.clock.now(),
    actorUserId: null,
    actorKind: 'system',
    action: 'machine.refused',
    targetType: 'session',
    targetId: sessionId,
    outcome: 'denied',
    detail: { reason: 'budget_exceeded' },
  });
  return { do: 'nothing' };
}

/** Writes the intent before the provider hears of it. */
export async function requestMachine(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  sessionId: string,
): Promise<Step> {
  const profile = await getSessionProviderProfile(trx, tenant, sessionId);
  // Held until the machine's row is written, so that the profile cannot be deleted in between.
  const removed = profile !== undefined && !(await shareProviderProfile(trx, tenant, profile.id));
  if (!profile || removed || profile.disabled) {
    const queued = await listQueuedTurns(trx, tenant, sessionId);
    const state = removed ? 'was removed' : 'is disabled';
    const error = `Could not start a machine: the session's compute provider ${state}. Move the session to another one`;
    await endTurns(trx, deps, tenant, queued, { how: 'fail', error });
    return { do: 'nothing' };
  }
  if (await isBudgetUsedUp(trx, deps, tenant)) return refuseForBudget(trx, deps, tenant, sessionId);
  const created = await createMachineGeneration(trx, tenant, {
    sessionId,
    profileVersionId: profile.versionId,
    now: deps.clock.now(),
  });
  // Cannot happen under the session's lock. If it does, the job is repeated.
  if (!created.ok) throw new Error('another machine was created for this session');
  await appendMachineStatus(trx, tenant, created.value);
  await auditMachine(trx, deps, tenant, created.value, 'machine.requested');
  return { do: 'provision', machine: created.value };
}

/**
 * Safe to repeat. A runtime that was only frozen continues, and gets no new token, which would restart
 * it: it notices the pause itself and connects again, because the old connection may be dead. Where a
 * pause keeps only the disk, a new runtime is started, once for each resume.
 */
async function resume(
  deps: ControllerDeps,
  tenant: TenantScope,
  machine: Machine,
  cause: BootCause,
): Promise<JobOutcome> {
  const { adapter, ctx } = await computeFor(deps, tenant, machine);
  const { pause } = await adapter.capabilities(ctx);
  try {
    const backstop = await adapter.resume(ctx, storedRef(machine), machine.lifetimeDeadlineAt);
    if (backstop.refused !== undefined) {
      const { machineKey } = machine;
      deps.log.error({ machineKey, ...backstop }, 'the provider will end a machine before its lifetime');
    }
  } catch (error) {
    if (!(error instanceof MachineNotFoundError || error instanceof MachineNotRunningError)) throw error;
    // Nothing the turn needs was on that machine, so it gets a new one.
    const lost = await withMachine(deps, tenant, machine.id, (trx, current) =>
      current.status === 'resuming'
        ? beginDestroy(trx, deps, tenant, current, 'machine_lost', { keepQueued: true })
        : Promise.resolve(current),
    );
    return waitFor(deps, lost ?? machine);
  }
  if (pause === 'disk') {
    // The api is not told that the machine is awake: only the new runtime can say that it is ready.
    await requestRestart(deps, tenant, machine.id, cause);
    return DONE;
  }
  await withTenant(deps.db, tenant, (trx) => notifyRuntimeControl(trx, tenant, machine.id));
  return DONE;
}

/** Looks again soon, and less often the longer the machine stays as it is. */
function waitFor(deps: ControllerDeps, machine: Machine): JobOutcome {
  const now = deps.clock.now();
  const seconds = Math.min(Math.max(secondsBetween(machine.statusChangedAt, now) / 2, 1), 30);
  return { status: 'defer', runAt: secondsAfter(now, seconds), reason: `the machine is ${machine.status}` };
}
