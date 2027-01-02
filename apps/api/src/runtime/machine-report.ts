import type { MachineBrowser, RuntimeFrame } from '@yoke/contracts';
import {
  appendEvent,
  type Db,
  getMachine,
  listPagesOfMachine,
  lockSession,
  type RuntimeBinding,
  setServerGoneAt,
  type Trx,
  updateMachine,
  withTenant,
} from '@yoke/db';
import { type MachineServers, serverGoneAt } from '@yoke/domain';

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
  { listening, directory, browser }: MachineReport,
  now: Date,
): Promise<void> {
  await withTenant(db, binding, async (trx) => {
    if (!(await lockSession(trx, binding, binding.sessionId))) return;
    const machine = await getMachine(trx, binding, binding.machineId);
    if (!machine) throw new Error('a connected runtime has no machine');
    if (browser) await noteBrowser(trx, binding, machine.browser, browser);
    // Also when the list is the same: pages can be older than what this api knows of their servers.
    await followServers(trx, binding, { listening, announcedPorts: machine.announcedPorts }, now);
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

/** Writes down which pages lost their server, and which have it back. `AccessHub` ends them in time. */
async function followServers(
  trx: Trx,
  binding: RuntimeBinding,
  servers: MachineServers,
  now: Date,
): Promise<void> {
  const { sessionId, machineId } = binding;
  for (const page of await listPagesOfMachine(trx, binding, { sessionId, machineId, now })) {
    const goneAt = serverGoneAt(page, servers, now);
    if (goneAt?.getTime() === page.serverGoneAt?.getTime()) continue;
    await setServerGoneAt(trx, binding, { grantId: page.id, goneAt });
  }
}

/** What is said in the conversation is said once: a report comes again after each connection. */
async function noteBrowser(
  trx: Trx,
  binding: RuntimeBinding,
  before: MachineBrowser | null,
  browser: MachineBrowser,
): Promise<void> {
  const isAsked = browser.asked !== null && browser.asked.id !== before?.asked?.id;
  const isOpened = browser.opened !== null && browser.opened.id !== before?.opened?.id;
  const isSame =
    before?.held === browser.held &&
    (before.driving ?? false) === (browser.driving ?? false) &&
    before.asked?.id === browser.asked?.id &&
    before.opened?.id === browser.opened?.id;
  if (isSame) return;
  await updateMachine(trx, binding, binding.machineId, { browser });
  // The first report of a machine whose browser nobody has used yet.
  if (before === null && !browser.held && !browser.driving && !isAsked && !isOpened) return;
  await appendEvent(trx, binding, {
    sessionId: binding.sessionId,
    event: { v: 1, type: 'browser.changed', browser, news: isAsked ? 'asked' : isOpened ? 'opened' : null },
  });
}

const ordered = (listening: MachineReport['listening']) =>
  // The database keeps the keys of an object in an order of its own.
  listening.map(({ port, process }) => [port, process]).sort(([a], [b]) => Number(a) - Number(b));
const samePorts = (a: MachineReport['listening'], b: MachineReport['listening']): boolean =>
  ordered(a).join() === ordered(b).join();
