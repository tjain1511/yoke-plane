import type { AccountLimits, LimitHit, PlanLimits } from '@yoke/contracts';

type Snapshot = Pick<AccountLimits, 'plan' | 'windows'>;

/**
 * What is known about an account after a report. A window that is not in it keeps its value and its age,
 * because harnesses report some windows only when they matter.
 */
export function mergeLimits(before: Snapshot | null, report: PlanLimits, now: Date): Snapshot {
  const observedAt = now.toISOString();
  const reported = new Map(report.windows.map((window) => [window.id, { ...window, observedAt }]));
  const kept = (before?.windows ?? []).map((window) => {
    const next = reported.get(window.id);
    reported.delete(window.id);
    return next ?? window;
  });
  return { plan: report.plan ?? before?.plan ?? null, windows: [...kept, ...reported.values()] };
}

/** What is known after the vendor was asked. It names every window, so one that is missing is gone. */
export const replaceLimits = (
  before: Pick<Snapshot, 'plan'> | null,
  report: PlanLimits,
  now: Date,
): Snapshot => mergeLimits({ plan: before?.plan ?? null, windows: [] }, report, now);

/** "5-hour", "weekly", "90-minute". */
export function windowName(minutes: number): string {
  if (minutes === 10_080) return 'weekly';
  if (minutes % 1_440 === 0) return `${String(minutes / 1_440)}-day`;
  return minutes % 60 === 0 ? `${String(minutes / 60)}-hour` : `${String(minutes)}-minute`;
}

const time = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' });

/** The error of a turn that a limit ended, for everybody who does not get the parts of it. */
export function describeLimitHit({ minutes, resetsAt }: LimitHit): string {
  const which = minutes === null ? 'A usage limit' : `The ${windowName(minutes)} usage limit`;
  const until =
    resetsAt === null
      ? 'The harness did not say when it resets.'
      : `It resets on ${time.format(new Date(resetsAt))} UTC.`;
  return `${which} of this account is reached. ${until}`;
}
