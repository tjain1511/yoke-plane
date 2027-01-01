import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { basename } from 'node:path';
import { type ListeningPort, MAX_LISTENING_PORTS } from '@yoke/contracts';

const POLL_MS = 2_000;
/** Polls without a port before it counts as closed: development servers restart all the time. */
const MISSES = 2;
/** `st` of a socket that listens. */
const LISTEN = '0A';
/** Services of a system are not what people work on. Web servers are. */
const FIRST_USER_PORT = 1024;
const WEB_PORTS = new Set([80, 443]);
const DEFAULT_EPHEMERAL = [32_768, 60_999] as const;

interface Socket {
  port: number;
  inode: string;
}

/** Sockets that a connection to a loopback address reaches, from `/proc/net/tcp` or `tcp6`. */
export function parseListening(table: string): Socket[] {
  return table
    .split('\n')
    .slice(1)
    .flatMap((line) => {
      const [, local = '', , state, , , , , , inode = '0'] = line.trim().split(/\s+/);
      const [address = '', port = ''] = local.split(':');
      return state === LISTEN && isReachable(address) ? [{ port: Number.parseInt(port, 16), inode }] : [];
    });
}

/** Addresses are in the byte order of the machine, in groups of four bytes. All of ours are little-endian. */
function isReachable(address: string): boolean {
  if (/^0+$/.test(address)) return true;
  const last = address.slice(-8);
  if (address.length === 8) return last.endsWith('7F');
  const before = address.slice(0, -8);
  // `::1`, and 127.0.0.0/8 written as an IPv6 address.
  return (
    (before === '0'.repeat(24) && last === '01000000') ||
    (before === `${'0'.repeat(16)}FFFF0000` && last.endsWith('7F'))
  );
}

const read = (path: string): string => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};

/** Local ports of outgoing connections. What listens there got any free one, and means nobody to find it. */
function ephemeralPorts(): readonly [number, number] {
  const [from, to] = read('/proc/sys/net/ipv4/ip_local_port_range').trim().split(/\s+/).map(Number);
  return from && to ? [from, to] : DEFAULT_EPHEMERAL;
}

interface Owner {
  pid: number;
  name: string;
}

/** The processes that hold these sockets. Those of other users stay unknown. */
function ownersOf(inodes: ReadonlySet<string>): Map<string, Owner> {
  const owners = new Map<string, Owner>();
  for (const entry of readdirSync('/proc')) {
    if (owners.size === inodes.size) break;
    if (!/^\d+$/.test(entry)) continue;
    let descriptors: string[];
    try {
      descriptors = readdirSync(`/proc/${entry}/fd`);
    } catch {
      continue;
    }
    for (const descriptor of descriptors) {
      let inode: string | undefined;
      try {
        inode = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${entry}/fd/${descriptor}`))?.[1];
      } catch {
        continue;
      }
      if (inode === undefined || !inodes.has(inode) || owners.has(inode)) continue;
      const [program = ''] = read(`/proc/${entry}/cmdline`).split('\0');
      const name = basename(program.split(' ')[0] ?? '') || read(`/proc/${entry}/comm`).trim();
      owners.set(inode, { pid: Number(entry), name: name.replace(/[^\w.+-]/g, '').slice(0, 64) });
    }
  }
  return owners;
}

export function listeners(): Socket[] {
  return ['tcp', 'tcp6'].flatMap((table) => parseListening(read(`/proc/net/${table}`)));
}

/** agent-browser also binds a private WebSocket for streaming. Even a manually named port must skip it. */
export function isBrowserControllerPort(port: number): boolean {
  const inodes = new Set(
    listeners()
      .filter((item) => item.port === port)
      .map(({ inode }) => inode),
  );
  if (!inodes.size) return false;
  return [...ownersOf(inodes).values()].some(({ name }) => name === 'agent-browser');
}

function descendsFrom(pid: number, ancestor: number): boolean {
  let current = pid;
  for (let depth = 0; depth < 100 && current > 1; depth++) {
    if (current === ancestor) return true;
    const stat = read(`/proc/${String(current)}/stat`);
    current = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1] ?? 0);
  }
  return false;
}

export interface PortWatchOptions {
  /** Processes of other machines are in the same system, as with the local provider. Only ours count then. */
  sharedHost?: { workdir: string };
  onChange: (listening: ListeningPort[]) => void;
  pollMs?: number;
}

/** Finds out what waits for connections on this machine, and says so whenever it changes. */
export class PortWatch {
  readonly #options: PortWatchOptions;
  readonly #ephemeral = ephemeralPorts();
  readonly #owners = new Map<string, Owner | null>();
  /** What belonged to nobody we know when we started: the machine's own services. */
  readonly #services = new Set<string>();
  readonly #missed = new Map<number, number>();
  #known = new Map<number, ListeningPort>();
  #timer: NodeJS.Timeout | undefined;

  constructor(options: PortWatchOptions) {
    this.#options = options;
  }

  get listening(): ListeningPort[] {
    return [...this.#known.values()].sort((a, b) => a.port - b.port).slice(0, MAX_LISTENING_PORTS);
  }

  start(): void {
    this.#look(true);
    this.#timer = setInterval(() => {
      this.#look(false);
    }, this.#options.pollMs ?? POLL_MS);
  }
  stop(): void {
    clearInterval(this.#timer);
  }

  #look(isFirst: boolean): void {
    const sockets = listeners().filter(({ port }) => this.#isInteresting(port));
    const fresh = new Set(sockets.map(({ inode }) => inode).filter((inode) => !this.#owners.has(inode)));
    if (fresh.size > 0) {
      const owners = ownersOf(fresh);
      for (const inode of fresh) {
        const owner = owners.get(inode) ?? null;
        this.#owners.set(inode, owner);
        if (isFirst && !owner) this.#services.add(inode);
      }
    }
    const present = new Set(sockets.map(({ inode }) => inode));
    for (const inode of this.#owners.keys()) if (!present.has(inode)) this.#owners.delete(inode);

    const now = new Map<number, ListeningPort>();
    for (const { port, inode } of sockets) {
      const owner = this.#owners.get(inode) ?? null;
      if (owner?.name === 'agent-browser') continue;
      if (this.#services.has(inode) || !this.#isOurs(owner)) continue;
      const name = owner?.name === '' ? undefined : owner?.name;
      now.set(port, { port, process: name ?? now.get(port)?.process ?? null });
    }
    this.#compare(now);
  }

  #compare(now: Map<number, ListeningPort>): void {
    const next = new Map(now);
    for (const [port, listening] of this.#known) {
      if (now.has(port)) {
        this.#missed.delete(port);
        continue;
      }
      const missed = (this.#missed.get(port) ?? 0) + 1;
      if (missed < MISSES) {
        this.#missed.set(port, missed);
        next.set(port, listening);
      } else this.#missed.delete(port);
    }
    const changed =
      next.size !== this.#known.size ||
      // One that is new has none, which is not the same as null either.
      [...next].some(([port, { process }]) => this.#known.get(port)?.process !== process);
    this.#known = next;
    if (changed) this.#options.onChange(this.listening);
  }

  #isInteresting(port: number): boolean {
    const [from, to] = this.#ephemeral;
    return (port >= FIRST_USER_PORT || WEB_PORTS.has(port)) && (port < from || port > to);
  }

  #isOurs(owner: Owner | null): boolean {
    if (owner?.pid === process.pid) return false;
    const { sharedHost } = this.#options;
    if (!sharedHost) return true;
    if (!owner) return false;
    if (descendsFrom(owner.pid, process.pid)) return true;
    // Started by us, and then left alone by whatever started it.
    try {
      const directory = readlinkSync(`/proc/${String(owner.pid)}/cwd`);
      return directory === sharedHost.workdir || directory.startsWith(`${sharedHost.workdir}/`);
    } catch {
      return false;
    }
  }
}
