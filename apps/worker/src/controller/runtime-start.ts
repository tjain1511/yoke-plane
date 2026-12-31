import { ComputeTimeoutError, type RuntimeBootstrap } from '@yoke/compute-adapters';
import {
  getMachine,
  type Machine,
  newId,
  pendingRuntimeStart,
  recordRuntimeToken,
  type TenantScope,
  tokenMatches,
  type Trx,
  withTenant,
} from '@yoke/db';
import { deriveToken, recoverToken } from '@yoke/secrets';
import { enqueue, type JobPayload } from '../jobs/kinds.ts';
import { DONE, type JobOutcome } from '../jobs/runner.ts';
import { failBoot } from './boot-timeout.ts';
import { computeFor, storedRef } from './compute.ts';
import { type ControllerDeps, secondsAfter } from './deps.ts';
import { joinNetworks } from './networks.ts';
import { withMachine } from './transitions.ts';

const BOOTSTRAP_TRIES = 3;
const TOKEN_PURPOSE = 'runtime-start';

/** For what a machine boots: the try, and the turn that waits for it if that is known. */
export type BootCause = Pick<JobPayload<'vm.start_runtime'>, 'bootAttempt' | 'turnId' | 'requestId'>;

const isStarting = ({ status }: Machine): boolean => status === 'booting' || status === 'resuming';

/**
 * Makes the token that a new runtime connects with, and the job that starts this runtime, in one
 * transaction. The token follows from its ID, so whoever repeats the job starts the same runtime.
 */
export async function requestRuntimeStart(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  { id: machineId, sessionId }: Pick<Machine, 'id' | 'sessionId'>,
  { bootAttempt, turnId, requestId }: BootCause,
): Promise<void> {
  const now = deps.clock.now();
  const id = newId();
  await recordRuntimeToken(trx, tenant, {
    id,
    token: deriveToken(deps.keyring, TOKEN_PURPOSE, id),
    machineId,
    expiresAt: secondsAfter(now, deps.settings.bootTimeoutSeconds),
  });
  await enqueue(trx, tenant, {
    kind: 'vm.start_runtime',
    key: id,
    payload: {
      machineId,
      tokenId: id,
      bootAttempt,
      sessionId,
      ...(turnId !== undefined && { turnId }),
      ...(requestId !== undefined && { requestId }),
    },
    runAt: now,
  });
}

/**
 * Asks for a new runtime on a machine that was resumed without its memory. Does nothing when the machine
 * no longer waits for one, or when another run of the job asked already: a second one would replace a
 * runtime that may be about to connect. The tokens of the runtime that ended with the pause stay valid
 * until this one is presented.
 */
export async function requestRestart(
  deps: ControllerDeps,
  tenant: TenantScope,
  machineId: string,
  cause: BootCause,
): Promise<void> {
  await withMachine(deps, tenant, machineId, async (trx, machine) => {
    if (machine.status !== 'resuming') return;
    if (await pendingRuntimeStart(trx, tenant, { machineId, now: deps.clock.now() })) return;
    await requestRuntimeStart(trx, deps, tenant, machine, cause);
  });
}

/**
 * `vm.start_runtime`. Safe to repeat, also after a worker died in the middle of it: with the same token
 * `bootstrap` installs what is missing, and leaves a runtime alone that is there already.
 */
export async function startRuntime(
  deps: ControllerDeps,
  tenant: TenantScope,
  payload: JobPayload<'vm.start_runtime'>,
): Promise<JobOutcome> {
  const { machineId, tokenId } = payload;
  const { machine, start } = await withTenant(deps.db, tenant, async (trx) => ({
    machine: await getMachine(trx, tenant, machineId),
    start: await pendingRuntimeStart(trx, tenant, { machineId, now: deps.clock.now() }),
  }));
  // It connected, was given up, or is out of time, which the boot timeout deals with.
  if (!machine || !isStarting(machine) || start?.id !== tokenId) return DONE;
  const token = recoverToken(deps.keyring, TOKEN_PURPOSE, tokenId, (candidate) =>
    tokenMatches(candidate, start.tokenHash),
  );
  const { machineKey } = machine;
  if (token === undefined) {
    deps.log.error({ machineKey }, 'the key that the token of a new runtime was made with is gone');
    await abandonRuntimeStart(deps, tenant, payload);
    return DONE;
  }

  const compute = await computeFor(deps, tenant, machine);
  const { adapter, ctx } = compute;
  const ref = storedRef(machine);
  // First, so that no turn runs before it is known which networks the machine is in.
  await joinNetworks(deps, tenant, machineId, compute, ref).catch((error: unknown) => {
    deps.log.error({ err: error, machineKey }, 'could not join private networks');
  });
  const boot: RuntimeBootstrap = {
    controlPlaneUrl: deps.settings.controlPlaneUrl,
    token,
    runtimeVersion: deps.settings.runtimeVersion,
  };
  for (let attempt = 1; ; attempt++) {
    try {
      const report = await adapter.bootstrap(ctx, ref, boot);
      deps.log.info({ machineKey, ...report }, 'runtime started');
      return DONE;
    } catch (error) {
      // Repeating with the same token changes nothing if the first call did take effect.
      if (error instanceof ComputeTimeoutError && attempt < BOOTSTRAP_TRIES) {
        deps.log.warn(
          { err: error, machineKey, attempt },
          'the runtime did not start yet; trying again on the same machine',
        );
        continue;
      }
      deps.log.error({ err: error, machineKey }, 'could not start the runtime');
      await abandonRuntimeStart(deps, tenant, payload);
      return DONE;
    }
  }
}

/** Gives the machine up without waiting for the boot timeout. Also for a job that failed too often. */
export async function abandonRuntimeStart(
  deps: ControllerDeps,
  tenant: TenantScope,
  { machineId, tokenId, bootAttempt }: JobPayload<'vm.start_runtime'>,
): Promise<void> {
  await withMachine(deps, tenant, machineId, async (trx, machine) => {
    // Otherwise it did connect, or the machine was given up already.
    if (!isStarting(machine)) return;
    // The machine may have been paused since, and now waits for another runtime.
    const start = await pendingRuntimeStart(trx, tenant, { machineId, now: deps.clock.now() });
    if (start && start.id !== tokenId) return;
    await failBoot(trx, deps, tenant, machine, bootAttempt);
  });
}
