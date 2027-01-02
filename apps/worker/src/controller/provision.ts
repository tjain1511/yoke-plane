import {
  ComputeNotAllowedError,
  ComputeRejectedError,
  type MachineRef,
  UnknownComputeAdapterError,
} from '@yoke/compute-adapters';
import type { MachineSize } from '@yoke/contracts';
import {
  getCurrentMachine,
  getMachine,
  lockSession,
  type Machine,
  type TenantScope,
  type Trx,
  updateMachine,
  withTenant,
} from '@yoke/db';
import { isLiveMachine } from '@yoke/domain';
import type { JobPayload } from '../jobs/kinds.ts';
import { DONE, type JobOutcome } from '../jobs/runner.ts';
import { enqueueBootTimeout } from './boot-timeout.ts';
import { enqueueRearm } from './backstop.ts';
import { type Compute, computeFor, destroyAndVerify } from './compute.ts';
import { type ControllerDeps, secondsAfter } from './deps.ts';
import { type BootCause, requestRuntimeStart } from './runtime-start.ts';
import {
  applyMachineEvent,
  auditMachine,
  beginDestroy,
  endTurns,
  listQueuedTurns,
  withMachine,
} from './transitions.ts';

/** The provider cannot meet what the platform needs. Repeating will not help. */
class IncompatibleProviderError extends Error {
  override readonly name = 'IncompatibleProviderError';
}

const isPermanent = (error: unknown): error is Error =>
  error instanceof ComputeRejectedError ||
  error instanceof ComputeNotAllowedError ||
  error instanceof UnknownComputeAdapterError ||
  error instanceof IncompatibleProviderError;

/**
 * Takes a machine from `requested` or `provisioning` to `booting`, and leaves the start of its runtime to
 * a job of its own. Several workers may do this at once, or one may continue what another left: `create`
 * returns the same machine for the same key, and only the worker that records it adds that job.
 */
export async function provision(
  deps: ControllerDeps,
  tenant: TenantScope,
  machineId: string,
  cause: BootCause,
): Promise<void> {
  const machine = await withTenant(deps.db, tenant, (trx) => getMachine(trx, tenant, machineId));
  if (!machine) return;

  let compute: Compute;
  let providerMaxSeconds: number | null;
  let ref: MachineRef;
  try {
    compute = await computeFor(deps, tenant, machine);
    providerMaxSeconds = await checkCapabilities(deps, compute);
    const claimed = await withMachine(deps, tenant, machineId, async (trx, current) => {
      if (current.status === 'requested') await applyMachineEvent(trx, deps, tenant, current, 'claim');
      return current.status === 'requested' || current.status === 'provisioning';
    });
    if (!claimed) return;
    ref = await compute.adapter.create(compute.ctx, {
      machineKey: machine.machineKey,
      lifetimeDeadlineAt: machine.lifetimeDeadlineAt,
    });
  } catch (error) {
    if (!isPermanent(error)) throw error;
    await rejectMachine(deps, tenant, machineId, error.message);
    return;
  }

  // Only for people to read, so a machine is as good without it.
  const size = await compute.adapter.size(compute.ctx, ref).catch((error: unknown) => {
    deps.log.warn(
      { err: error, machineKey: machine.machineKey },
      'the provider did not say how large a machine is',
    );
    return null;
  });
  const recorded = await withMachine(deps, tenant, machineId, async (trx, current) => {
    if (current.status === 'provisioning') {
      await recordCreated(trx, deps, tenant, current, { ref, size }, cause, providerMaxSeconds);
    }
    return current.status;
  });
  if (!recorded || !isLiveMachine(recorded) || recorded === 'destroying') {
    // It was given up while the provider was still creating it.
    await destroyAndVerify(compute, ref);
  }
}

/**
 * Never downgrades silently: a provider that falls short is refused with the reason. Returns the
 * longest the provider's own timer can be set to.
 */
async function checkCapabilities(deps: ControllerDeps, { adapter, ctx }: Compute): Promise<number | null> {
  const { isolation, maxLifetimeSeconds } = await adapter.capabilities(ctx);
  if (isolation === 'process' && !deps.settings.allowProcessIsolation) {
    throw new IncompatibleProviderError(
      `the provider "${adapter.kind}" does not isolate machines and is only allowed in development`,
    );
  }
  return maxLifetimeSeconds;
}

async function recordCreated(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  machine: Machine,
  { ref, size }: { ref: MachineRef; size: MachineSize | null },
  cause: BootCause,
  providerMaxSeconds: number | null,
): Promise<void> {
  const session = await lockSession(trx, tenant, machine.sessionId);
  // Somebody deleted it while the provider made the machine.
  if (!session) {
    await updateMachine(trx, tenant, machine.id, { providerRef: { ...ref } });
    await beginDestroy(trx, deps, tenant, machine, 'session_deleted');
    return;
  }
  const now = deps.clock.now();
  // Waiting for the provider is not idling.
  const idleDeadlineAt = secondsAfter(now, session.effective.idleTimeoutSeconds);
  await updateMachine(trx, tenant, machine.id, {
    providerRef: { ...ref },
    ...(size && { size }),
    ...(idleDeadlineAt > machine.idleDeadlineAt && { idleDeadlineAt }),
  });
  const booting = await applyMachineEvent(trx, deps, tenant, machine, 'provider_ready');
  await enqueueBootTimeout(trx, deps, tenant, booting, cause.bootAttempt);
  await enqueueRearm(trx, deps, tenant, booting, providerMaxSeconds);
  await requestRuntimeStart(trx, deps, tenant, machine, cause);
}

/** The provider refused, so nothing exists there. */
async function rejectMachine(
  deps: ControllerDeps,
  tenant: TenantScope,
  machineId: string,
  reason: string,
): Promise<void> {
  await withMachine(deps, tenant, machineId, async (trx, machine) => {
    if (machine.status !== 'requested' && machine.status !== 'provisioning') return;
    await applyMachineEvent(trx, deps, tenant, machine, 'provider_rejected', reason);
    await auditMachine(trx, deps, tenant, machine, 'machine.failed', { outcome: 'failed', reason });
    await failQueued(trx, deps, tenant, machine.sessionId, reason);
  });
}

const failQueued = async (
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  sessionId: string,
  reason: string,
): Promise<void> =>
  endTurns(trx, deps, tenant, await listQueuedTurns(trx, tenant, sessionId), {
    how: 'fail',
    error: `Could not start a machine: ${reason}`,
  });

/** `vm.continue_provision`: finishes what a worker that died left behind. */
export async function continueProvisioning(
  deps: ControllerDeps,
  tenant: TenantScope,
  { machineId }: JobPayload<'vm.continue_provision'>,
): Promise<JobOutcome> {
  await provision(deps, tenant, machineId, { bootAttempt: 1 });
  return DONE;
}

/** The last attempt failed. The provider may still have created something, so it is torn down. */
export async function abandonProvisioning(
  deps: ControllerDeps,
  tenant: TenantScope,
  target: JobPayload<'turn.dispatch'> | JobPayload<'vm.continue_provision'>,
  error: string,
): Promise<void> {
  await withTenant(deps.db, tenant, async (trx) => {
    const sessionId =
      'sessionId' in target ? target.sessionId : (await getMachine(trx, tenant, target.machineId))?.sessionId;
    if (sessionId === undefined || !(await lockSession(trx, tenant, sessionId))) return;
    const machine = await getCurrentMachine(trx, tenant, sessionId);
    if (machine?.status === 'requested' || machine?.status === 'provisioning') {
      await beginDestroy(trx, deps, tenant, machine, 'provision_failed');
    }
    await failQueued(trx, deps, tenant, sessionId, error);
  });
}
