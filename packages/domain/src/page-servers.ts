import { type ListeningPort, MAX_LISTENING_PORTS } from '@yoke/contracts';

/**
 * How long a page waits for its server to come back. Counted from the report that it is gone, which comes two
 * to four seconds after the fact. A development server that restarts itself needs a few seconds, and one that
 * somebody stops, changes and starts again rarely more than half a minute.
 */
export const SERVER_GRACE_SECONDS = 30;

/** What decides over a page when its server comes and goes (ADR 0038). */
export interface ServedPage {
  port: number | null;
  /** Ends with its server. Otherwise somebody opened it by its number, and it stays. */
  followsServer: boolean;
  /** Since when its server is gone. Null: it listens, or none was ever seen. */
  serverGoneAt: Date | null;
}

/** What is known of the servers of a machine. */
export interface MachineServers {
  listening: readonly ListeningPort[];
  /** Ports on which something listened before, too. */
  announcedPorts: readonly number[];
}

const listensOn = (port: number | null, { listening }: Pick<MachineServers, 'listening'>): boolean =>
  listening.some((one) => one.port === port);
/** A full list leaves some out, so a port that is missing says nothing. */
const isComplete = ({ listening }: Pick<MachineServers, 'listening'>): boolean =>
  listening.length < MAX_LISTENING_PORTS;

/** `serverGoneAt` of a page after the machine said what listens on it. */
export function serverGoneAt(page: ServedPage, machine: MachineServers, now: Date): Date | null {
  if (listensOn(page.port, machine)) return null;
  if (page.serverGoneAt || !isComplete(machine)) return page.serverGoneAt;
  // Machines do not report all ports. What was never seen there cannot be known to be gone.
  const wasSeen = page.port !== null && machine.announcedPorts.includes(page.port);
  return page.followsServer || wasSeen ? now : null;
}

/** When the patience with a missing server ends. Null while it is there, or was never seen. */
export const serverGraceEnd = ({ serverGoneAt: goneAt }: Pick<ServedPage, 'serverGoneAt'>): Date | null =>
  goneAt && new Date(goneAt.getTime() + SERVER_GRACE_SECONDS * 1000);

/**
 * What has to happen to a page whose server did not come back. One that stays becomes private: whatever
 * listens there next may be something else, and nobody decided to show that to everybody.
 */
export function afterServer(
  page: Omit<ServedPage, 'port'> & { isPublic: boolean },
  now: Date,
): 'end' | 'make_private' | null {
  const end = serverGraceEnd(page);
  if (!end || now < end) return null;
  if (page.followsServer) return 'end';
  return page.isPublic ? 'make_private' : null;
}

/** Machines leave out ports of their system, and those that outgoing connections get by chance. */
const isReported = (port: number): boolean =>
  port === 80 || port === 443 || (port >= 1_024 && port < 32_768) || port > 60_999;

/** Whether something listens on the port of a page, as far as anybody can tell. Undefined: no machine. */
export function pageListens(
  page: ServedPage,
  machine: (MachineServers & { status: string; directory: string | null }) | undefined,
): boolean | null {
  if (machine?.status !== 'running') return false;
  if (listensOn(page.port, machine)) return true;
  if (page.serverGoneAt) return false;
  // Before its first report a machine has no directory either.
  if (machine.directory === null || !isComplete(machine) || page.port === null) return null;
  return isReported(page.port) ? false : null;
}
