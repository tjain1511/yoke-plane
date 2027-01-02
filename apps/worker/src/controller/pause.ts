import { MachineNotFoundError, MachineNotRunningError } from '@yoke/compute-adapters';
import { setTimeout as sleep } from 'node:timers/promises';
import { getMachine, type Machine, requestEnvironment, type TenantScope, withTenant } from '@yoke/db';
import type { JobPayload } from '../jobs/kinds.ts';
import { DONE, type JobOutcome } from '../jobs/runner.ts';
import { computeFor, storedRef } from './compute.ts';
import type { ControllerDeps } from './deps.ts';
import {
  applyMachineEvent,
  auditMachine,
  beginDestroy,
  clockAction,
  redispatchQueued,
  withMachine,
} from './transitions.ts';

/** What a runtime needs to drop values that it holds. One that does not answer must not keep a machine running. */
const CLEAR_LIMIT_MS = 5_000;
const CLEAR_POLL_MS = 100;

/**
 * Waits until the runtime has taken the values of the session off the machine, because a provider may write its
 * memory to a disk (ADR 0057). The api tells it to, as soon as the machine is `pausing`.
 */
async function valuesGone(deps: ControllerDeps, tenant: TenantScope, machine: Machine): Promise<void> {
  let current: Machine | undefined = machine;
  const deadline = performance.now() + CLEAR_LIMIT_MS;
  while (current?.status === 'pausing' && current.environmentAt !== null) {
    if (performance.now() > deadline) {
      deps.log.warn({ machineId: machine.id }, 'paused before its runtime said that the values are gone');
      return;
    }
    await sleep(CLEAR_POLL_MS);
    current = await withTenant(deps.db, tenant, (trx) => getMachine(trx, tenant, machine.id));
  }
}

/** `vm.pause`: pauses a machine that is still idle. */
export async function pauseMachine(
  deps: ControllerDeps,
  tenant: TenantScope,
  { machineId, reason }: JobPayload<'vm.pause'>,
): Promise<JobOutcome> {
  const known = await withTenant(deps.db, tenant, (trx) => getMachine(trx, tenant, machineId));
  if (!known) return DONE;
  const { adapter, ctx } = await computeFor(deps, tenant, known);
  const canPause = (await adapter.capabilities(ctx)).pause !== 'none';

  const pausing = await withMachine(deps, tenant, machineId, async (trx, machine) => {
    // An earlier run got this far.
    if (machine.status === 'pausing') return machine;
    const action = await clockAction(trx, deps, tenant, machine);
    if (action === 'destroy') await beginDestroy(trx, deps, tenant, machine, 'expired');
    if (action !== 'pause') return undefined;
    if (!canPause) {
      await beginDestroy(trx, deps, tenant, machine, 'idle_no_pause');
      return undefined;
    }
    await requestEnvironment(trx, tenant, machineId);
    return applyMachineEvent(trx, deps, tenant, machine, 'idle_deadline');
  });
  if (!pausing) return DONE;
  await valuesGone(deps, tenant, pausing);

  try {
    await adapter.pause(ctx, storedRef(pausing));
  } catch (error) {
    if (!(error instanceof MachineNotFoundError || error instanceof MachineNotRunningError)) throw error;
    await withMachine(deps, tenant, machineId, async (trx, machine) => {
      if (machine.status === 'pausing') {
        await beginDestroy(trx, deps, tenant, machine, 'machine_lost', { keepQueued: true });
      }
    });
    return DONE;
  }

  await withMachine(deps, tenant, machineId, async (trx, machine) => {
    if (machine.status !== 'pausing') return;
    await applyMachineEvent(trx, deps, tenant, machine, 'paused');
    await auditMachine(trx, deps, tenant, machine, 'machine.paused', { reason });
    await redispatchQueued(trx, deps, tenant, machine.sessionId);
  });
  return DONE;
}

/** A machine that cannot be paused would keep running at a cost, so it is destroyed. */
export async function abandonPause(
  deps: ControllerDeps,
  tenant: TenantScope,
  { machineId }: JobPayload<'vm.pause'>,
): Promise<void> {
  await withMachine(deps, tenant, machineId, async (trx, machine) => {
    if (machine.status === 'pausing') await beginDestroy(trx, deps, tenant, machine, 'pause_failed');
  });
}
