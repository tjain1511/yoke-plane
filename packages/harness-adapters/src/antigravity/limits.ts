import type { LimitHit, LimitWindow, PlanLimits } from '@yoke/contracts';
import { z } from 'zod';
import { LimitsUnavailableError } from '../vendor-limits.ts';

/** Prints how much of the plan is left. It asks Google, and uses nothing of it. */
export const USAGE_ARGS = ['usage', '--json'];

const Usage = z.object({
  status: z.literal('SUCCESS'),
  command: z.object({
    data: z.object({
      groups: z.array(
        z.object({
          name: z.string().optional(),
          buckets: z
            .array(
              z.object({
                id: z.string().min(1).max(200),
                window: z.string().optional(),
                remaining_fraction: z.number().optional(),
                reset_time: z.string().optional(),
              }),
            )
            .default([]),
        }),
      ),
    }),
  }),
});

const MINUTES: Record<string, number> = { '5h': 5 * 60, weekly: 7 * 24 * 60 };

function resetOf(time = ''): string | null {
  const at = Date.parse(time);
  // A window that has not begun says 1970.
  return Number.isNaN(at) || at <= 0 ? null : new Date(at).toISOString();
}

/** The answer to `agy usage --json`. Throws `LimitsUnavailableError` when it has no limits in it. */
export function parseUsage(output: string, plan: string | null = null): PlanLimits {
  const usage = Usage.safeParse(parseJson(output));
  if (!usage.success) throw new LimitsUnavailableError('unavailable', 'the answer has another shape');
  const { groups } = usage.data.command.data;
  const windows = groups.flatMap(({ name, buckets }) =>
    buckets.flatMap(({ id, window = '', remaining_fraction: left, reset_time: reset }): LimitWindow[] =>
      left === undefined
        ? []
        : [
            {
              id,
              // Models of one group share a limit. The one group of the free plan covers all it has.
              scope: groups.length > 1 ? (name?.slice(0, 200) ?? null) : null,
              minutes: MINUTES[window] ?? null,
              usedPercent: Math.round((1 - Math.min(1, Math.max(0, left))) * 1_000) / 10,
              resetsAt: resetOf(reset),
            },
          ],
    ),
  );
  if (windows.length === 0) throw new LimitsUnavailableError('unavailable', 'the answer has no limit');
  return { plan, windows: windows.slice(0, 50) };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Whether an error is about a limit of the plan. Which one is not said. */
export const limitOf = (error: string): LimitHit | undefined =>
  /\bError 429\b|RESOURCE_EXHAUSTED|quota (?:exceeded|exhausted)|usage limit/i.test(error)
    ? { window: null, minutes: null, resetsAt: null }
    : undefined;

const Tier = z.object({
  _meta: z.object({ antigravity: z.object({ tier: z.object({ id: z.string().min(1) }) }) }),
});
/** The plan, by its ID: the name can be a part of the login file, which is never shown. */
export const planOf = (opened: unknown): string | null =>
  Tier.safeParse(opened)
    .data?._meta.antigravity.tier.id.replace(/-tier$/, '')
    .slice(0, 100) ?? null;
