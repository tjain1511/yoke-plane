import type { LimitWindow } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { describeLimitHit, mergeLimits, replaceLimits, windowName } from './index.ts';

const early = new Date('2026-12-29T10:00:00.000Z');
const late = new Date('2026-12-29T11:00:00.000Z');
const window = (id: string, usedPercent: number): LimitWindow => ({
  ...{ id, scope: null, minutes: 300, resetsAt: null },
  usedPercent,
});

describe('the limits of a plan', () => {
  it('keep a window that a report leaves out, with its age, and the plan', () => {
    const first = mergeLimits(null, { plan: 'plus', windows: [window('a', 1), window('b', 2)] }, early);
    const next = mergeLimits(first, { plan: null, windows: [window('c', 4), window('b', 3)] }, late);
    expect(next.plan).toBe('plus');
    expect(next.windows.map(({ id, usedPercent, observedAt }) => [id, usedPercent, observedAt])).toEqual([
      ['a', 1, early.toISOString()],
      ['b', 3, late.toISOString()],
      ['c', 4, late.toISOString()],
    ]);
  });

  it('drop a window that the vendor does not name any more, and keep the plan', () => {
    const first = mergeLimits(null, { plan: 'plus', windows: [window('a', 1), window('b', 2)] }, early);
    expect(replaceLimits(first, { plan: null, windows: [window('b', 3)] }, late)).toEqual({
      plan: 'plus',
      windows: [{ ...window('b', 3), observedAt: late.toISOString() }],
    });
  });

  it.each([
    [300, '5-hour'],
    [10_080, 'weekly'],
    [1_440, '1-day'],
    [90, '90-minute'],
  ])('call %i minutes %s', (minutes, name) => {
    expect(windowName(minutes)).toBe(name);
  });

  it('say plainly that one was reached', () => {
    const resetsAt = '2026-12-29T13:34:00.000Z';
    expect(describeLimitHit({ window: 'five_hour', minutes: 300, resetsAt })).toBe(
      'The 5-hour usage limit of this account is reached. It resets on 29 December 2026 at 13:34 UTC.',
    );
    expect(describeLimitHit({ window: null, minutes: null, resetsAt: null })).toBe(
      'A usage limit of this account is reached. The harness did not say when it resets.',
    );
  });
});
