import type { AccountLimits, LimitHit } from '@yoke/contracts';

type Window = AccountLimits['windows'][number];

/** From here on it is worth a warning. */
const NEARLY_FULL = 80;
/** After that long the number says little about now. */
const STALE_MS = 6 * 3_600_000;

/** "5-hour limit", "Weekly limit". */
export function limitName(minutes: number | null, scope: string | null = null): string {
  const time =
    minutes === null
      ? 'Limit'
      : minutes === 10_080
        ? 'Weekly limit'
        : minutes % 1_440 === 0
          ? `${String(minutes / 1_440)}-day limit`
          : minutes % 60 === 0
            ? `${String(minutes / 60)}-hour limit`
            : `${String(minutes)}-minute limit`;
  return scope === null ? time : `${time}, ${scope}`;
}

export type WindowState = 'reset' | 'stale' | 'current';

/** A window that has reset since it was seen has a new start that nobody reported yet. */
export function stateOf({ resetsAt, observedAt }: Window, now: number): WindowState {
  if (resetsAt !== null && new Date(resetsAt).getTime() <= now) return 'reset';
  return now - new Date(observedAt).getTime() > STALE_MS ? 'stale' : 'current';
}

export type Level = 'ok' | 'high' | 'full';
export const levelOf = (usedPercent: number): Level =>
  usedPercent >= 100 ? 'full' : usedPercent >= NEARLY_FULL ? 'high' : 'ok';

/** The window that ends the work first, of those that say something about now. */
export function fullestWindow(
  { windows }: AccountLimits,
  now: number,
): (Window & { usedPercent: number }) | null {
  const known = windows.flatMap((window) =>
    window.usedPercent === null || stateOf(window, now) === 'reset'
      ? []
      : { ...window, usedPercent: window.usedPercent },
  );
  return known.sort((a, b) => b.usedPercent - a.usedPercent)[0] ?? null;
}

/** Whether a limit that ended a turn may still hold. Without a reset time that cannot be told. */
export const stillHolds = ({ resetsAt }: LimitHit, now: number): boolean =>
  resetsAt !== null && new Date(resetsAt).getTime() > now;
