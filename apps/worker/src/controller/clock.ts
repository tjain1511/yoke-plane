import {
  getMachine,
  listMachinesDueForDestroy,
  listMachinesDueForPause,
  listSilentMachines,
  type MachineRef,
  withTenant,
} from '@yoke/db';
import { isRuntimeLost } from '@yoke/domain';
import { enqueue } from '../jobs/kinds.ts';
import { type ControllerDeps, secondsAfter } from './deps.ts';
import { beginDestroy, clockAction, withMachine } from './transitions.ts';

const BATCH = 500;

/**
 * Enqueues a pause or teardown for every machine whose idle or lifetime deadline has passed, and gives
 * up machines whose runtime went silent.
 */
export async function clockTick(deps: ControllerDeps): Promise<void> {
  const now = deps.clock.now();
  const due = [
    ...(await listMachinesDueForDestroy(deps.db, { now, limit: BATCH })),
    ...(await listMachinesDueForPause(deps.db, { now, limit: BATCH })),
  ];
  for (const ref of due) {
    try {
      await enqueueDue(deps, ref);
    } catch (error) {
      deps.log.error(
        {
          err: error,
          organizationId: ref.organizationId,
          sessionId: ref.sessionId,
          machineKey: ref.machineKey,
        },
        'could not check the clocks of a machine',
      );
    }
  }
  // After the deadlines, which name the better reason when both apply.
  await giveUpSilent(deps, now);
}

/** Without its runtime a machine stays "working", or idle and unable to run a turn, until it expires. */
async function giveUpSilent(deps: ControllerDeps, now: Date): Promise<void> {
  const limitSeconds = deps.settings.runtimeSilenceSeconds;
  const silent = await listSilentMachines(deps.db, { since: secondsAfter(now, -limitSeconds), limit: BATCH });
  for (const ref of silent) {
    const tenant = { organizationId: ref.organizationId };
    try {
      await withMachine(deps, tenant, ref.id, async (trx, machine) => {
        // The API may have heard from it since.
        if (!isRuntimeLost(machine, { now, listeningSince: deps.startedAt, limitSeconds })) return;
        await beginDestroy(trx, deps, tenant, machine, 'runtime_lost');
        deps.log.warn(
          {
            organizationId: ref.organizationId,
            sessionId: ref.sessionId,
            machineKey: ref.machineKey,
            heardAt: machine.lastHeartbeatAt,
          },
          'runtime lost',
        );
      });
    } catch (error) {
      deps.log.error(
        {
          err: error,
          organizationId: ref.organizationId,
          sessionId: ref.sessionId,
          machineKey: ref.machineKey,
        },
        'could not give up a silent machine',
      );
    }
  }
}

/** The lists only narrow the search down. The rule itself lives in @yoke/domain. */
function enqueueDue(deps: ControllerDeps, ref: MachineRef): Promise<void> {
  const tenant = { organizationId: ref.organizationId };
  return withTenant(deps.db, tenant, async (trx) => {
    const machine = await getMachine(trx, tenant, ref.id);
    if (!machine) return;
    const action = await clockAction(trx, deps, tenant, machine);
    const job = { key: machine.id, runAt: deps.clock.now() };
    if (action === 'destroy') {
      const payload = { machineId: machine.id, reason: 'expired' };
      await enqueue(trx, tenant, { ...job, kind: 'vm.destroy', payload });
    } else if (action === 'pause') {
      await enqueue(trx, tenant, { ...job, kind: 'vm.pause', payload: { machineId: machine.id } });
    }
  });
}
