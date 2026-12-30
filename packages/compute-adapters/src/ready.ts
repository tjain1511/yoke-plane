import { setTimeout as sleep } from 'node:timers/promises';
import type { BootstrapReport, MachineRef } from './adapter.ts';
import { ComputeTimeoutError } from './errors.ts';

/** What one look at a machine found: what the caller needs of it, or what it does not have yet. */
export type Look<T> =
  | { ready: T }
  | {
      missing: string;
      /** The reason to give when it never comes. By default a timeout, after which the caller may try again. */
      otherwise?: Error;
    };

export interface Ready<T> {
  value: T;
  waitedMs: number;
  /** What was missing at first, each thing once. Empty when nothing was. */
  waitedFor: string[];
}

/**
 * Waits for a machine that was seen running a moment ago, but not by this look. Answers of a provider may
 * be older than the one before, and the state may change before the address is known. `look` throws when
 * waiting would not help.
 */
export async function whenReady<T>(
  ref: MachineRef,
  look: () => Promise<Look<T>>,
  { readyMs, pollMs }: { readyMs: number; pollMs: number },
): Promise<Ready<T>> {
  const since = performance.now();
  const waitedFor: string[] = [];
  for (let delay = pollMs / 4; ; delay = Math.min(delay * 2, pollMs * 2)) {
    const seen = await look();
    const waitedMs = Math.round(performance.now() - since);
    if ('ready' in seen) return { value: seen.ready, waitedMs, waitedFor };
    if (!waitedFor.includes(seen.missing)) waitedFor.push(seen.missing);
    if (waitedMs > readyMs) {
      throw (
        seen.otherwise ??
        new ComputeTimeoutError(`machine ${ref.machineKey} is not ready for its runtime: ${seen.missing}`)
      );
    }
    await sleep(delay);
  }
}

/** Says in the report of a bootstrap what it had to wait for, so that the log names it. */
export const withWait = (
  report: BootstrapReport,
  { waitedMs, waitedFor }: Ready<unknown>,
): BootstrapReport =>
  waitedFor.length === 0 ? report : { ...report, waitedFor, timings: { ready: waitedMs, ...report.timings } };
