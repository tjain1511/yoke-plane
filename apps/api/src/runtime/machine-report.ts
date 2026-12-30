import type { RuntimeFrame } from '@yoke/contracts';
import {
  appendEvent,
  type Db,
  getMachine,
  lockSession,
  type RuntimeBinding,
  updateMachine,
  withTenant,
} from '@yoke/db';

/** Ports that a machine has announced are remembered up to this number, so that a row cannot grow forever. */
const MAX_ANNOUNCED = 500;

type MachineReport = Extract<RuntimeFrame, { type: 'machine.report' }>;

/**
 * Stores what a machine says about itself, and tells the conversation when ports changed. A port that
 * comes and goes, as with a server that restarts at every change, is news only once.
 */
export async function ingestMachineReport(
  db: Db,
  binding: RuntimeBinding,
  { listening, directory }: MachineReport,
): Promise<void> {
  await withTenant(db, binding, async (trx) => {
    await lockSession(trx, binding, binding.sessionId);
    const machine = await getMachine(trx, binding, binding.machineId);
    if (!machine) throw new Error('a connected runtime has no machine');
    const sameDirectory = machine.directory === directory;
    if (sameDirectory && JSON.stringify(ordered(machine.listening)) === JSON.stringify(ordered(listening))) {
      return;
    }
    const announced = new Set(machine.announcedPorts);
    const opened = listening.filter(({ port }) => !announced.has(port));
    const announcedPorts = [...machine.announcedPorts, ...opened.map(({ port }) => port)];
    await updateMachine(trx, binding, machine.id, {
      listening,
      directory,
      announcedPorts: announcedPorts.slice(-MAX_ANNOUNCED),
    });
    if (samePorts(machine.listening, listening)) return;
    await appendEvent(trx, binding, {
      sessionId: binding.sessionId,
      event: { v: 1, type: 'ports.changed', listening, opened },
    });
  });
}

const ordered = (listening: MachineReport['listening']) =>
  // The database keeps the keys of an object in an order of its own.
  listening.map(({ port, process }) => [port, process]).sort(([a], [b]) => Number(a) - Number(b));
const samePorts = (a: MachineReport['listening'], b: MachineReport['listening']): boolean =>
  ordered(a).join() === ordered(b).join();
