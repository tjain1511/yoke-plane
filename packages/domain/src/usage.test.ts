import { expect, it } from 'vitest';
import { checkBudget, checkCostBudget, describeCostRefusal, monthOf } from './usage.ts';

it('counts months in UTC, across the year', () => {
  expect(monthOf(new Date('2030-12-31T23:59:59.999Z'))).toEqual({
    from: new Date('2030-12-01T00:00:00Z'),
    to: new Date('2031-01-01T00:00:00Z'),
  });
});

it.each([
  [null, 1e9, false],
  [2, 7_199, false],
  [2, 7_200, true],
  [0, 0, true],
])('a budget of %s hours after %s seconds', (budget, seconds, exceeded) => {
  expect(checkBudget(budget, seconds).exceeded).toBe(exceeded);
});

it.each([
  [10_000_000, 0, 'ok', 0],
  [10_000_000, 7_999_999, 'ok', 79],
  [10_000_000, 8_000_000, 'warning', 80],
  // Never 100 while something is left.
  [10_000_000, 9_999_999, 'warning', 99],
  [10_000_000, 10_000_000, 'exceeded', 100],
  [10_000_000, 25_000_000, 'exceeded', 250],
  [0, 0, 'exceeded', 100],
])('a budget of %s micros after %s', (limit, used, level, percent) => {
  expect(checkCostBudget(limit, used)).toEqual({ level, percent });
});

it('says which budget is used up and until when', () => {
  const { to } = monthOf(new Date('2030-12-31T23:59:59.999Z'));
  expect(describeCostRefusal('project', to)).toBe(
    'the cost budget of this project is used up for this month; it resets on 1 January 2031 (UTC)',
  );
});
