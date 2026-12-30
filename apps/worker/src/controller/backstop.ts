import { MachineNotFoundError } from '@yoke/compute-adapters';
import { getMachine, type Machine, type TenantScope, type Trx, withTenant } from '@yoke/db';
import { LIFETIME_BOUND } from '@yoke/domain';
import { enqueue, type JobPayload } from '../jobs/kinds.ts';
import { DONE, type JobOutcome } from '../jobs/runner.ts';
import { computeFor, storedRef } from './compute.ts';
import { type ControllerDeps, secondsAfter, secondsBetween } from './deps.ts';

/** How much of the provider's timer may run down before it is set again. The rest is for outages. */
const REARM_AFTER = 0.75;

/** For a machine that is to live longer than the provider's timer can be set to at once. */
export async function enqueueRearm(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  machine: Machine,
  providerMaxSeconds: number | null,
): Promise<void> {
  const now = deps.clock.now();
  if (providerMaxSeconds === null) return;
  if (secondsBetween(now, machine.lifetimeDeadlineAt) < providerMaxSeconds) return;
  await enqueue(trx, tenant, {
    kind: 'vm.rearm_backstop',
    key: machine.id,
    payload: { machineId: machine.id },
    runAt: secondsAfter(now, providerMaxSeconds * REARM_AFTER),
  });
}

/** `vm.rearm_backstop`: sets the provider's timer again, until it reaches past the lifetime. */
export async function rearmBackstop(
  deps: ControllerDeps,
  tenant: TenantScope,
  { machineId }: JobPayload<'vm.rearm_backstop'>,
): Promise<JobOutcome> {
  const machine = await withTenant(deps.db, tenant, (trx) => getMachine(trx, tenant, machineId));
  if (!machine || !LIFETIME_BOUND.includes(machine.status)) return DONE;
  const { adapter, ctx } = await computeFor(deps, tenant, machine);
  try {
    const backstop = await adapter.rearmBackstop(ctx, storedRef(machine), machine.lifetimeDeadlineAt);
    const { firesAt, refused } = backstop;
    if (refused !== undefined) {
      const { machineKey } = machine;
      deps.log.error({ machineKey, firesAt, refused }, 'the provider will end a machine before its lifetime');
    }
    if (!firesAt || refused !== undefined || firesAt >= machine.lifetimeDeadlineAt) return DONE;
    const now = deps.clock.now();
    const runAt = secondsAfter(now, secondsBetween(now, firesAt) * REARM_AFTER);
    return { status: 'defer', runAt, reason: 'the provider timer is set' };
  } catch (error) {
    // The reconciler deals with machines that are gone.
    if (error instanceof MachineNotFoundError) return DONE;
    throw error;
  }
}
