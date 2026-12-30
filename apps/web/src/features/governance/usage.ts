import type { UsageReport, UsageRow } from '@yoke/contracts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';

const hours = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
/** "12.5 h". A little is not nothing. */
export function formatHours(value: number): string {
  return value > 0 && value < 0.05 ? 'under 0.1 h' : `${hours.format(value)} h`;
}
export const hoursOf = (seconds: number) => seconds / 3_600;

const money = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const formatCost = (micros: number | null) =>
  micros === null ? 'No rate set' : money.format(micros / 1_000_000);

/** Harnesses are the only rows that come without a name for people. */
export const rowLabel = ({ groupBy }: UsageReport, { key, label }: UsageRow): string =>
  groupBy === 'harness' ? ((HARNESS_NAMES as Record<string, string>)[key] ?? label) : label;

/** Without any rate the column would only say so on every line. */
export const hasCosts = ({ rows }: UsageReport) =>
  rows.some(({ estimatedCostMicros: cost }) => (cost ?? 0) > 0);
