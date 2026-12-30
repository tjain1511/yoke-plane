import { CacheCount, type ModelUsage } from '@yoke/contracts';

/** A count that a CLI reports. Anything else is 0. */
export const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;

/** The counts of a cache, and which of them the CLI said nothing about. */
export function cacheCounts(
  raw: Record<CacheCount, unknown>,
): Pick<ModelUsage, 'cacheReadTokens' | 'cacheWriteTokens' | 'unreported'> {
  const unreported = CacheCount.options.filter((name) => typeof raw[name] !== 'number');
  return {
    cacheReadTokens: count(raw.cacheReadTokens),
    cacheWriteTokens: count(raw.cacheWriteTokens),
    ...(unreported.length > 0 && { unreported }),
  };
}

/** One decimal, so that a report that says the same is the same. */
export const percent = (value: number): number => Math.min(1_000, Math.max(0, Math.round(value * 10) / 10));

/** The seconds since 1970 that vendors use. Null for what is not such a time. */
export function isoTime(seconds: number | null | undefined): string | null {
  if (typeof seconds !== 'number' || seconds <= 0 || seconds > 32_503_680_000) return null;
  return new Date(seconds * 1_000).toISOString();
}
