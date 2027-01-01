import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { basename } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { MachineProcess } from '@yoke/contracts';
import { isHarnessProcess } from '@yoke/harness-adapters';
import { listeners } from './listening-ports.ts';

/** In the environment of every harness, and so of all that it starts, also once nothing else connects them. */
export const WORKDIR_VARIABLE = 'YOKE_AGENT_WORKDIR';

/** What takes less time is a step of the agent, and not something that runs in the background. */
const LEAST_AGE_MS = 5_000;
const SAMPLE_MS = 250;
const MOST_PROCESSES = 50;
const MOST_CHARS = 2_000;
/** How long a process has to end by itself. */
const GRACE_MS = 3_000;
/** As the kernel tells times to programs, on every architecture that we run on. */
const TICKS_PER_SECOND = 100;
const PAGE_BYTES = 4_096;
/** Variables whose values say nothing secret. Those of all others are masked in a command. */
const PLAIN_VARIABLES = new Set(
  'PATH HOME PWD OLDPWD SHELL USER LOGNAME LANG TERM TMPDIR SHLVL HOSTNAME _ DISPLAY'.split(' '),
);
const LEAST_SECRET_CHARS = 6;

interface Found {
  pid: number;
  parent: number;
  group: number;
  /** In ticks since the system started. */
  startedAt: number;
  cpuTicks: number;
  memoryBytes: number;
}

const read = (path: string): string => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};

const environmentOf = (pid: number): Map<string, string> =>
  new Map(
    read(`/proc/${String(pid)}/environ`)
      .split('\0')
      .flatMap((entry) => {
        const at = entry.indexOf('=');
        return at > 0 ? [[entry.slice(0, at), entry.slice(at + 1)] as const] : [];
      }),
  );

function find(pid: number): Found | undefined {
  const stat = read(`/proc/${String(pid)}/stat`);
  // The name before it is in brackets and can hold anything.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const [state, parent, group] = fields;
  const [user, system, startedAt, pages] = [11, 12, 19, 21].map((index) => Number(fields[index]));
  if (state === undefined || state === 'Z' || state === 'X' || !startedAt) return undefined;
  return {
    ...{ pid, parent: Number(parent), group: Number(group), startedAt },
    cpuTicks: (user ?? 0) + (system ?? 0),
    memoryBytes: Math.max(0, pages ?? 0) * PAGE_BYTES,
  };
}

/**
 * What a harness started, by what a signal goes to: a negative number is a process group, with a command and
 * everything that it started itself. What shares the group of the runtime is taken one by one, because a
 * signal to that group would end the runtime.
 */
function groupsOf(workdir: string): Map<number, Found[]> {
  const groups = new Map<number, Found[]>();
  const ownGroup = find(process.pid)?.group;
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    const found = find(Number(entry));
    // The harness itself, and its helpers, which end with it.
    if (!found || isHarnessProcess(found.group)) continue;
    if (environmentOf(found.pid).get(WORKDIR_VARIABLE) !== workdir) continue;
    const target = found.group === ownGroup || found.group <= 1 ? found.pid : -found.group;
    groups.set(target, [...(groups.get(target) ?? []), found]);
  }
  for (const members of groups.values()) members.sort((a, b) => a.startedAt - b.startedAt || a.pid - b.pid);
  return groups;
}

/** The leader, or what has been there the longest once that is gone. */
const headOf = (members: readonly Found[]): Found | undefined =>
  members.find(({ pid, group }) => pid === group) ?? members[0];
const idOf = ({ pid, startedAt }: Found) => `${String(pid)}-${String(startedAt)}`;

/** A harness wraps commands in a shell of its own, which would hide what runs. */
export function shownCommand(args: readonly string[]): string {
  const at = args.findIndex((arg) => /^-\w*c$/.test(arg));
  const inShell = /(?:^|\/)(?:ba|da|z|a)?sh$/.test(args[0] ?? '') && at > 0;
  const line = inShell ? args.slice(at + 1).find((arg) => !arg.startsWith('-')) : undefined;
  if (line === undefined) return args.join(' ');
  // `eval 'command' < /dev/null`, in which a quote is written as `'"'"'` or `'\''`.
  const quoted = /(?:^|\s)eval '((?:[^']|'"'"'|'\\'')*)'/.exec(line)?.[1];
  return quoted?.replaceAll(`'"'"'`, `'`).replaceAll(`'\\''`, `'`) ?? line;
}

/** A process that an earlier turn left has the secrets of that turn, which nobody else knows any more. */
function masked(command: string, environment: ReadonlyMap<string, string>): string {
  const secrets = [...environment]
    .filter(([name, value]) => value.length >= LEAST_SECRET_CHARS && !PLAIN_VARIABLES.has(name))
    .filter(([name]) => name !== WORKDIR_VARIABLE)
    .map(([, value]) => value)
    .sort((a, b) => b.length - a.length);
  return secrets.reduce((text, secret) => text.replaceAll(secret, '[redacted]'), command);
}

function directoryOf(pid: number): string | null {
  try {
    return readlinkSync(`/proc/${String(pid)}/cwd`).slice(0, 1_000);
  } catch {
    return null;
  }
}

function socketsOf(pid: number): string[] {
  try {
    return readdirSync(`/proc/${String(pid)}/fd`).flatMap((descriptor) => {
      try {
        const link = readlinkSync(`/proc/${String(pid)}/fd/${descriptor}`);
        return /^socket:\[(\d+)\]$/.exec(link)?.[1] ?? [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

const ticksOf = (members: readonly Found[]) => members.reduce((sum, { cpuTicks }) => sum + cpuTicks, 0);

/**
 * What the harnesses of one session left running on the machine, whether they still know of it or not. Linux
 * only, as every session machine; elsewhere nothing is found.
 */
export class AgentProcesses {
  readonly #workdir: string;
  readonly #leastAgeMs: number;

  readonly #isHarness: (pid: number) => boolean;

  constructor(workdir: string, leastAgeMs = LEAST_AGE_MS, isHarness = isHarnessProcess) {
    this.#workdir = workdir;
    this.#leastAgeMs = leastAgeMs;
    this.#isHarness = isHarness;
  }

  #isAttached(pid: number): boolean {
    for (let at: number | undefined = pid; at !== undefined && at > 1; at = find(at)?.parent) {
      if (this.#isHarness(at)) return true;
    }
    return false;
  }

  async list(): Promise<MachineProcess[]> {
    if (process.platform !== 'linux') return [];
    const before = new Map([...groupsOf(this.#workdir)].map(([group, all]) => [group, ticksOf(all)]));
    if (before.size === 0) return [];
    const sampledAt = performance.now();
    await sleep(SAMPLE_MS);
    const seconds = (performance.now() - sampledAt) / 1_000;
    const bootedAt = Number(/^btime (\d+)$/m.exec(read('/proc/stat'))?.[1] ?? 0) * 1_000;
    const ports = new Map(listeners().map(({ inode, port }) => [inode, port]));
    const found = [...groupsOf(this.#workdir)].flatMap(([group, members]): MachineProcess[] => {
      const head = headOf(members);
      const ticksBefore = before.get(group);
      if (!head || ticksBefore === undefined) return [];
      const startedAt = bootedAt + (head.startedAt / TICKS_PER_SECOND) * 1_000;
      if (Date.now() - startedAt < this.#leastAgeMs) return [];
      const args = read(`/proc/${String(head.pid)}/cmdline`)
        .split('\0')
        .filter(Boolean);
      // The shared browser belongs to the platform, also when a command of the agent was the first to need it.
      if (basename(args[0]?.split(' ')[0] ?? '') === 'agent-browser') return [];
      const open = members.flatMap(({ pid }) => socketsOf(pid)).flatMap((inode) => ports.get(inode) ?? []);
      const used = Math.max(0, ticksOf(members) - ticksBefore) / TICKS_PER_SECOND / seconds;
      return [
        {
          id: idOf(head),
          command: masked(shownCommand(args), environmentOf(head.pid)).slice(0, MOST_CHARS),
          cwd: directoryOf(head.pid),
          startedAt: new Date(startedAt).toISOString(),
          cpuPercent: Math.round(used * 100),
          memoryBytes: members.reduce((sum, { memoryBytes }) => sum + memoryBytes, 0),
          ports: [...new Set(open)].sort((a, b) => a - b).slice(0, 50),
          attached: this.#isAttached(head.pid),
        },
      ];
    });
    return found.sort((a, b) => a.startedAt.localeCompare(b.startedAt)).slice(0, MOST_PROCESSES);
  }

  /** Ends one with everything that it started. False: it is not there any more. */
  async end(id: string): Promise<boolean> {
    if (process.platform !== 'linux') return false;
    // Looked for again each time: its number may belong to something else by now.
    const targetOf = () =>
      [...groupsOf(this.#workdir)].find(([, members]) => members.some((member) => idOf(member) === id))?.[0];
    const signal = (name: NodeJS.Signals) => {
      const target = targetOf();
      if (target === undefined) return false;
      try {
        process.kill(target, name);
      } catch {
        // It has just ended.
      }
      return true;
    };
    if (!signal('SIGTERM')) return false;
    for (let waited = 0; waited < GRACE_MS; waited += 100) {
      await sleep(100);
      if (targetOf() === undefined) return true;
    }
    signal('SIGKILL');
    return true;
  }
}
