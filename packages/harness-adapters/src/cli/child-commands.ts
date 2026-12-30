import { readdirSync, readFileSync } from 'node:fs';

interface Child {
  pid: number;
  /** When it began, in ticks. Together with the ID it names one process for good. */
  startedAt: string;
  args: string[];
}

function childOf(parent: number, pid: number): Child | undefined {
  try {
    const stat = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    // The name before it is in brackets and can hold anything.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const [, ppid, group] = fields;
    const startedAt = fields[19];
    // Only one that leads its own group can be ended with all that it started, and nothing else.
    if (Number(ppid) !== parent || Number(group) !== pid || startedAt === undefined) return undefined;
    const args = readFileSync(`/proc/${String(pid)}/cmdline`, 'utf8')
      .split('\0')
      .filter(Boolean);
    return { pid, startedAt, args };
  } catch {
    return undefined;
  }
}

/**
 * The commands that one process runs, so that a single one can be ended when its program has no request for
 * that. Linux only, as every session machine; elsewhere nothing is found.
 */
export class ChildCommands {
  readonly #parent: number;
  readonly #claimed = new Set<string>();

  constructor(parent: number) {
    this.#parent = parent;
  }

  #all(): Child[] {
    try {
      return readdirSync('/proc')
        .filter((name) => /^\d+$/.test(name))
        .flatMap((name) => childOf(this.#parent, Number(name)) ?? []);
    } catch {
      return [];
    }
  }

  /**
   * What ends the command that was started with this line. Undefined when it cannot be told apart: a shell
   * replaces itself with a single command, so without the line it must be the only one not known yet.
   */
  claim(line: string): (() => void) | undefined {
    const key = ({ pid, startedAt }: Child) => `${String(pid)}/${startedAt}`;
    const unknown = this.#all().filter((child) => !this.#claimed.has(key(child)));
    const byLine = unknown.filter(({ args }) => args.at(-1) === line || args.join(' ') === line);
    const [child, ...others] = byLine.length > 0 ? byLine : unknown;
    if (!child || (byLine.length === 0 && others.length > 0)) return undefined;
    this.#claimed.add(key(child));
    const end = (signal: NodeJS.Signals) => {
      // Its ID may belong to another process by now.
      if (childOf(this.#parent, child.pid)?.startedAt !== child.startedAt) return;
      try {
        process.kill(-child.pid, signal);
      } catch {
        // It has just ended.
      }
    };
    return () => {
      end('SIGTERM');
      setTimeout(() => {
        end('SIGKILL');
      }, 2_000).unref();
    };
  }
}
