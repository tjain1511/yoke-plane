import type { TokenReport } from '@yoke/contracts';

/** More series than that cannot be told apart by colour. The rest becomes one. */
const MOST_SERIES = 5;
/** Tailwind has to find whole names. The order keeps neighbours apart for people who are colour-blind. */
export const SERIES_COLORS = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3', 'bg-chart-4', 'bg-chart-5'];
const REST_COLOR = 'bg-chart-rest';

export interface Series {
  id: string;
  label: string;
  color: string;
}
export interface Column {
  /** Like `2026-12-29`. */
  date: string;
  total: number;
  /** In the order of the series, without empty ones. */
  parts: { series: Series; value: number }[];
}
export interface ChartData {
  series: Series[];
  columns: Column[];
}

type Row = Pick<TokenReport['rows'][number], 'key'> & { label: string };
type Amount = 'costMicros' | 'listPriceMicros';

const DAY = 86_400_000;
const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);

/**
 * One column for each day of the period, days without use included. `rows` has the largest first; the
 * colours follow the names, so that they stay when the amounts change places.
 */
export function chartData(
  { days }: Pick<TokenReport, 'days'>,
  rows: readonly Row[],
  amount: Amount,
  { from, to }: { from: string; to: string },
): ChartData {
  const spent = rows.filter(({ key }) => days.some((day) => day.key === key && day[amount] > 0));
  const shown = spent.slice(0, MOST_SERIES).sort((a, b) => a.label.localeCompare(b.label));
  const series: Series[] = shown.map(({ key, label }, index) => ({
    id: String(key),
    label,
    color: SERIES_COLORS[index] ?? REST_COLOR,
  }));
  const rest: Series = { id: 'rest', label: 'All others', color: REST_COLOR };
  if (spent.length > MOST_SERIES) series.push(rest);
  const seriesOf = new Map(shown.map(({ key }, index) => [key, series[index] ?? rest]));

  const values = new Map<string, Map<Series, number>>();
  for (const day of days) {
    if (day[amount] === 0) continue;
    const column = values.get(day.date) ?? new Map<Series, number>();
    const own = seriesOf.get(day.key) ?? rest;
    column.set(own, (column.get(own) ?? 0) + day[amount]);
    values.set(day.date, column);
  }
  const columns: Column[] = [];
  const last = new Date(to).getTime();
  for (let time = Date.parse(dayOf(Date.parse(from))); time <= last; time += DAY) {
    const date = dayOf(time);
    const column = values.get(date);
    const parts = series.flatMap((item) => {
      const value = column?.get(item);
      return value === undefined ? [] : { series: item, value };
    });
    columns.push({ date, parts, total: parts.reduce((sum, { value }) => sum + value, 0) });
  }
  return { series, columns };
}

/** A round number at or above the highest column. */
export function axisTop(columns: readonly Column[]): number {
  const most = Math.max(1, ...columns.map(({ total }) => total));
  const size = 10 ** Math.floor(Math.log10(most));
  return ([1, 2, 5, 10].find((step) => step * size >= most) ?? 10) * size;
}
