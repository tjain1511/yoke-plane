import { type Machine, pendingRuntimeStart, type TenantScope, type Trx } from '@yoke/db';
import { enqueue, type JobPayload } from '../jobs/kinds.ts';
import { DONE, type JobOutcome } from '../jobs/runner.ts';
import { type ControllerDeps, secondsAfter } from './deps.ts';
import { beginDestroy, endTurns, listQueuedTurns, withMachine } from './transitions.ts';

const MAX_BOOT_ATTEMPTS = 2;

/** Expects the runtime to connect within the boot timeout, starting now. */
export function enqueueBootTimeout(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  machine: Machine,
  bootAttempt: number,
): Promise<void> {
  return enqueue(trx, tenant, {
    kind: 'vm.boot_timeout',
    key: machine.id,
    payload: { machineId: machine.id, bootAttempt },
    runAt: secondsAfter(deps.clock.now(), deps.settings.bootTimeoutSeconds),
  });
}

/** `vm.boot_timeout`: gives up a machine whose runtime did not connect in time. */
export async function handleBootTimeout(
  deps: ControllerDeps,
  tenant: TenantScope,
  { machineId, bootAttempt }: JobPayload<'vm.boot_timeout'>,
): Promise<JobOutcome> {
  const outcome = await withMachine(deps, tenant, machineId, async (trx, machine): Promise<JobOutcome> => {
    if (machine.status !== 'booting' && machine.status !== 'resuming') return DONE;
    // The job may date from the first boot, and the machine may have been paused and resumed since.
    // A runtime started late, because the provider took long to resume, still gets its whole time.
    const now = deps.clock.now();
    const dueAt =
      (await pendingRuntimeStart(trx, tenant, { machineId, now }))?.expiresAt ??
      secondsAfter(machine.statusChangedAt, deps.settings.bootTimeoutSeconds);
    if (now < dueAt) return { status: 'defer', runAt: dueAt, reason: 'still in time' };
    await failBoot(trx, deps, tenant, machine, bootAttempt);
    return DONE;
  });
  return outcome ?? DONE;
}

/** Destroys the machine. The queued turns get one more machine, then fail. */
export async function failBoot(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  machine: Machine,
  bootAttempt: number,
): Promise<void> {
  await beginDestroy(trx, deps, tenant, machine, 'boot_timeout');
  const queued = await listQueuedTurns(trx, tenant, machine.sessionId);
  const [first] = queued;
  if (!first) return;
  if (bootAttempt >= MAX_BOOT_ATTEMPTS) {
    const error = `The machine did not start in time, ${String(bootAttempt)} times in a row. Send the message again to retry.`;
    await endTurns(trx, deps, tenant, queued, { how: 'fail', error });
    return;
  }
  const next = bootAttempt + 1;
  await enqueue(trx, tenant, {
    kind: 'turn.dispatch',
    key: `${first.id}:boot${String(next)}`,
    payload: {
      sessionId: machine.sessionId,
      turnId: first.id,
      bootAttempt: next,
      ...(first.requestId !== null && { requestId: first.requestId }),
    },
    runAt: deps.clock.now(),
  });
}
