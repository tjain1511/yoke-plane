import type { AccountLimits } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { formatTokens, formatUsd, tokensIn, totalTokens } from './amounts.ts';
import { axisTop, chartData } from './chart-data.ts';
import { fullestWindow, levelOf, limitName, stateOf, stillHolds } from './limits.ts';

const NOW = Date.parse('2026-12-29T12:00:00Z');
type Window = AccountLimits['windows'][number];
const window = (change: Partial<Window> = {}): Window => ({
  ...{ id: 'five_hour', scope: null, minutes: 300, usedPercent: 40 },
  ...{ resetsAt: '2026-12-29T14:00:00Z', observedAt: '2026-12-29T11:50:00Z' },
  ...change,
});
const limits = (...windows: Window[]) => ({ windows }) as AccountLimits;

describe('limits', () => {
  it('are named by their length and by what they cover', () => {
    expect([300, 10_080, 1_440, 45, null].map((minutes) => limitName(minutes))).toEqual([
      '5-hour limit',
      'Weekly limit',
      '1-day limit',
      '45-minute limit',
      'Limit',
    ]);
    expect(limitName(10_080, 'Opus')).toBe('Weekly limit, Opus');
  });

  it('say how much their number still means', () => {
    expect(stateOf(window(), NOW)).toBe('current');
    expect(stateOf(window({ observedAt: '2026-12-29T05:00:00Z' }), NOW)).toBe('stale');
    expect(stateOf(window({ resetsAt: '2026-12-29T11:59:00Z' }), NOW)).toBe('reset');
    expect([79, 80, 100, 104].map(levelOf)).toEqual(['ok', 'high', 'full', 'full']);
    const limit = { window: null, minutes: null, resetsAt: null };
    expect(stillHolds(limit, NOW)).toBe(false);
    expect(stillHolds({ ...limit, resetsAt: '2026-12-29T14:00:00Z' }, NOW)).toBe(true);
  });

  it('are as full as the fullest window that has not reset', () => {
    const weekly = window({ id: 'seven_day', usedPercent: 60 });
    const over = window({ id: 'old', usedPercent: 99, resetsAt: '2026-12-29T11:00:00Z' });
    const unknown = window({ id: 'unknown', usedPercent: null });
    expect(fullestWindow(limits(window(), over, unknown, weekly), NOW)?.id).toBe('seven_day');
    expect(fullestWindow(limits(over, unknown), NOW)).toBeNull();
  });
});

describe('amounts', () => {
  it('never show something as nothing', () => {
    expect([0, 10, 1_500, 20_460, 73_890_000].map(formatUsd)).toEqual([
      '$0.00',
      'under $0.0001',
      '$0.0015',
      '$0.02',
      '$73.89',
    ]);
    expect(formatTokens(12_340)).toBe('12.3K');
  });

  it('count each token once', () => {
    const tokens = {
      ...{ inputTokens: 1, cacheReadTokens: 10, cacheWriteTokens: 100 },
      ...{ outputTokens: 1_000, reasoningTokens: 900 },
    };
    expect([tokensIn(tokens), totalTokens(tokens)]).toEqual([111, 1_111]);
  });
});

describe('the chart', () => {
  const period = { from: '2026-12-01T00:00:00Z', to: '2026-12-03T10:00:00Z' };
  const day = (date: string, key: string | null, costMicros: number) => ({
    ...{ date, key, costMicros },
    ...{ tokens: 1, listPriceMicros: 0 },
  });
  const row = (key: string | null) => ({ key, label: key ?? 'No name' });

  it('has a column for every day and keeps the colour of a name when its rank changes', () => {
    const days = [day('2026-12-01', 'b', 5), day('2026-12-01', 'a', 2), day('2026-12-03', null, 1)];
    const { series, columns } = chartData({ days }, [row('b'), row('a'), row(null)], 'costMicros', period);
    expect(series.map(({ label }) => label)).toEqual(['a', 'b', 'No name']);
    expect(columns.map(({ date, total }) => [date, total])).toEqual([
      ['2026-12-01', 7],
      ['2026-12-02', 0],
      ['2026-12-03', 1],
    ]);
    expect(columns[0]?.parts.map(({ series: { id }, value }) => [id, value])).toEqual([
      ['a', 2],
      ['b', 5],
    ]);
    const other = chartData({ days }, [row('a'), row('b'), row(null)], 'costMicros', period);
    expect(other.series).toEqual(series);
  });

  it('puts what does not fit into five series together, and leaves out what cost nothing', () => {
    const keys = ['g', 'f', 'e', 'd', 'c', 'b', 'a'];
    const days = [...keys.map((key) => day('2026-12-02', key, 10)), day('2026-12-02', 'free', 0)];
    const { series, columns } = chartData({ days }, [...keys, 'free'].map(row), 'costMicros', period);
    expect(series.map(({ label }) => label)).toEqual(['c', 'd', 'e', 'f', 'g', 'All others']);
    expect(new Set(series.map(({ color }) => color)).size).toBe(6);
    expect(columns[1]?.parts.at(-1)?.value).toBe(20);
    expect(columns[1]?.total).toBe(70);
  });

  it('has a round number at the top', () => {
    const top = (total: number) => axisTop([{ date: '', total, parts: [] }]);
    expect([0, 1, 7, 1_200_000, 5_000_001].map(top)).toEqual([1, 1, 10, 2_000_000, 10_000_000]);
  });
});
