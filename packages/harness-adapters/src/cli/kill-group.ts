import type { ChildProcess } from 'node:child_process';

/** Ends a program that leads its own process group, and whatever it started. */
export async function killGroup(child: ChildProcess): Promise<void> {
  const { pid } = child;
  if (pid === undefined) return;
  const over = child.exitCode !== null || child.signalCode !== null;
  const closed = over ? undefined : new Promise((resolve) => child.once('close', resolve));
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
  await closed;
}
