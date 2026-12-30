import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

/** Identifies one process for good: Linux reuses a pid, but not together with its start time. */
export interface ProcessId {
  pid: number;
  startTime: string;
}

export type ProcessState = 'running' | 'stopped' | 'gone';

/** From /proc, so this adapter needs Linux. The product only runs in Linux containers. */
function readStat(pid: number): { state: string; startTime: string } | null {
  try {
    const stat = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    // The second field is the program name in parentheses and may contain spaces.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { state: fields[0] ?? '', startTime: fields[19] ?? '' };
  } catch {
    return null;
  }
}

export function identify(pid: number): ProcessId | null {
  const stat = readStat(pid);
  return stat && { pid, startTime: stat.startTime };
}

export function processState(id: ProcessId): ProcessState {
  const stat = readStat(id.pid);
  // Z and X are processes that ended but were not collected by their parent yet.
  if (stat?.startTime !== id.startTime || ['Z', 'X'].includes(stat.state)) return 'gone';
  return stat.state === 'T' ? 'stopped' : 'running';
}

/** Signals the process and its children, which share its process group. */
export function signalGroup(id: ProcessId, signal: NodeJS.Signals): void {
  // If another process has the pid now, the group is not ours either.
  const current = readStat(id.pid);
  if (current && current.startTime !== id.startTime) return;
  try {
    process.kill(-id.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

/** True once the process is in `state`, false if that takes longer than `limitMs`. */
export async function waitForState(id: ProcessId, state: ProcessState, limitMs: number): Promise<boolean> {
  const deadline = performance.now() + limitMs;
  while (processState(id) !== state) {
    if (performance.now() > deadline) return false;
    await sleep(10);
  }
  return true;
}
