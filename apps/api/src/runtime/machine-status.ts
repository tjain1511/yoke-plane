import {
  appendEvent,
  getMachine,
  type Machine,
  type RuntimeBinding,
  setMachineStatus,
  toMachineView,
  type Trx,
} from '@yoke/db';
import { nextMachineStatus } from '@yoke/domain';

/**
 * Applies `runtime_connected` when the machine is waiting for it, and tells the session's stream.
 * Otherwise the machine stays as it is: it may already be running, or the worker may not have
 * recorded yet that it is booting. Call it for everything a runtime sends, not only its handshake: a
 * machine that was frozen and woken may keep its connection. `connected` says that the machine just
 * became ready for turns. Hold the session lock.
 */
export async function markRuntimeConnected(
  trx: Trx,
  binding: RuntimeBinding,
  now: Date,
): Promise<{ machine: Machine; connected: boolean }> {
  const machine = await getMachine(trx, binding, binding.machineId);
  if (!machine) throw new Error('a connected runtime has no machine');
  const next = nextMachineStatus(machine.status, 'runtime_connected');
  if (!next.ok) return { machine, connected: false };
  const moved = await setMachineStatus(trx, binding, {
    machineId: machine.id,
    from: machine.status,
    to: next.value,
    now,
  });
  if (!moved.ok) throw new Error(`machine ${machine.id} changed while its session was locked`);
  await appendEvent(trx, binding, {
    sessionId: binding.sessionId,
    event: { v: 1, type: 'machine.status', machine: toMachineView(moved.value) },
  });
  return { machine: moved.value, connected: true };
}
