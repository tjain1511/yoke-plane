import { ComputeTimeoutError, type MachineRef, type RuntimeBootstrap } from '@yoke/compute-adapters';
import { type Machine, mintRuntimeToken, pendingRuntimeStart, type TenantScope, type Trx } from '@yoke/db';
import { failBoot } from './boot-timeout.ts';
import type { Compute } from './compute.ts';
import { type ControllerDeps, secondsAfter } from './deps.ts';
import { joinNetworks } from './networks.ts';
import { withMachine } from './transitions.ts';

const BOOTSTRAP_TRIES = 3;

/** The token a new runtime connects with. Whoever gets it has to start that runtime. */
export const mintBootToken = (
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  machine: Pick<Machine, 'id'>,
): Promise<string> =>
  mintRuntimeToken(trx, tenant, {
    machineId: machine.id,
    expiresAt: secondsAfter(deps.clock.now(), deps.settings.bootTimeoutSeconds),
  });

/**
 * Claims the start of a new runtime on a machine that was resumed without its memory. Undefined when
 * the machine no longer waits for one, or when another run of the job claimed it: a second bootstrap
 * would replace a runtime that may be about to connect. The tokens of the runtime that ended with the
 * pause stay valid until this one is presented.
 */
export const claimRestart = (
  deps: ControllerDeps,
  tenant: TenantScope,
  machineId: string,
): Promise<string | undefined> =>
  withMachine(deps, tenant, machineId, async (trx, machine) => {
    if (machine.status !== 'resuming') return undefined;
    if (await pendingRuntimeStart(trx, tenant, { machineId, now: deps.clock.now() })) return undefined;
    return mintBootToken(trx, deps, tenant, machine);
  });

/** The token exists only here, so a failure cannot be retried later: the boot counts as failed. */
export async function startRuntime(
  deps: ControllerDeps,
  tenant: TenantScope,
  machineId: string,
  compute: Compute,
  ref: MachineRef,
  token: string,
  bootAttempt: number,
): Promise<void> {
  const { adapter, ctx } = compute;
  // First, so that no turn runs before it is known which networks the machine is in.
  await joinNetworks(deps, tenant, machineId, compute, ref).catch((error: unknown) => {
    deps.log.error({ err: error, machineKey: ref.machineKey }, 'could not join private networks');
  });
  const boot: RuntimeBootstrap = {
    controlPlaneUrl: deps.settings.controlPlaneUrl,
    token,
    runtimeVersion: deps.settings.runtimeVersion,
  };
  for (let attempt = 1; ; attempt++) {
    try {
      const report = await adapter.bootstrap(ctx, ref, boot);
      deps.log.info({ machineKey: ref.machineKey, ...report }, 'runtime started');
      return;
    } catch (error) {
      // Repeating with the same token changes nothing if the first call did take effect.
      if (error instanceof ComputeTimeoutError && attempt < BOOTSTRAP_TRIES) {
        deps.log.warn(
          { err: error, machineKey: ref.machineKey, attempt },
          'the runtime did not start yet; trying again on the same machine',
        );
        continue;
      }
      deps.log.error({ err: error, machineKey: ref.machineKey }, 'could not start the runtime');
      break;
    }
  }
  await withMachine(deps, tenant, machineId, async (trx, machine) => {
    // Otherwise it did connect, or the machine was given up already.
    if (machine.status === 'booting' || machine.status === 'resuming') {
      await failBoot(trx, deps, tenant, machine, bootAttempt);
    }
  });
}
