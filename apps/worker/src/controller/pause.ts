import { MachineNotFoundError, MachineNotRunningError } from '@yoke/compute-adapters';
import { getMachine, type TenantScope, withTenant } from '@yoke/db';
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

/** `vm.pause`: pauses a machine that is still idle. */
export async function pauseMachine(
  deps: ControllerDeps,
  tenant: TenantScope,
  { machineId }: JobPayload<'vm.pause'>,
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
    return applyMachineEvent(trx, deps, tenant, machine, 'idle_deadline');
  });
  if (!pausing) return DONE;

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
    await auditMachine(trx, deps, tenant, machine, 'machine.paused', { reason: 'idle' });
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
