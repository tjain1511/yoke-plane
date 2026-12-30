import type { TenantScope } from '@yoke/db';
import { isLiveMachine } from '@yoke/domain';
import type { JobPayload } from '../jobs/kinds.ts';
import { DONE, type JobOutcome } from '../jobs/runner.ts';
import { computeFor, destroyAndVerify, observe, storedRef } from './compute.ts';
import type { ControllerDeps } from './deps.ts';
import { beginDestroy, finishDestroy, withMachine } from './transitions.ts';

/** `vm.destroy`: the machine is `destroyed` only once the provider shows nothing under its key. */
export async function destroyMachine(
  deps: ControllerDeps,
  tenant: TenantScope,
  { machineId, reason }: JobPayload<'vm.destroy'>,
): Promise<JobOutcome> {
  const machine = await withMachine(deps, tenant, machineId, (trx, current) =>
    beginDestroy(trx, deps, tenant, current, reason),
  );
  if (!machine || !isLiveMachine(machine.status)) return DONE;

  // Any error here leaves the row in `destroying`, and the job is repeated.
  const compute = await computeFor(deps, tenant, machine);
  const ref = machine.providerRef ? storedRef(machine) : (await observe(compute, machine))?.ref;
  if (ref) await destroyAndVerify(compute, ref);

  await withMachine(deps, tenant, machineId, async (trx, current) => {
    if (current.status === 'destroying') await finishDestroy(trx, deps, tenant, current, reason);
  });
  return DONE;
}
