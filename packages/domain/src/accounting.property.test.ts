import { ModelUsage, PlanLimits } from '@yoke/contracts';
import { arbitraryOf, fc } from '@yoke/contracts/testing';
import { expect, it } from 'vitest';
import { mergeLimits } from './plan-limits.ts';
import { addTokens, costOf, mergeModelUsage } from './pricing.ts';

/** Sums of these are still exact. No turn comes near. */
const count = fc.nat(1_000_000_000);
const tokens = {
  ...{ inputTokens: count, cacheReadTokens: count, cacheWriteTokens: count, outputTokens: count },
  reasoningTokens: count,
};
const model = fc.constantFrom(null, 'small', 'large');
const usages = fc.array(
  fc
    .tuple(arbitraryOf(ModelUsage), fc.record({ ...tokens, model, reportedCostMicros: fc.option(count) }))
    .map(([part, numbers]) => ({ ...ModelUsage.parse(part), ...numbers })),
  { maxLength: 12 },
);
const sorted = (list: ModelUsage[]) =>
  list
    .map((one) => ({ ...one, unreported: [...(one.unreported ?? [])].sort() }))
    .sort((a, b) => String(a.model).localeCompare(String(b.model)));

it('a turn used the same, however its usage is split and in whatever order it is reported', () => {
  fc.assert(
    fc.property(
      usages.chain((all) =>
        fc.tuple(fc.constant(all), fc.shuffledSubarray(all, { minLength: all.length }), fc.nat(all.length)),
      ),
      ([all, shuffled, cut]) => {
        const inParts = [...mergeModelUsage(shuffled.slice(0, cut)), ...mergeModelUsage(shuffled.slice(cut))];
        expect(sorted(mergeModelUsage(inParts))).toEqual(sorted(mergeModelUsage(all)));
      },
    ),
  );
});

it('a turn that is counted in two parts costs the same, but for the rounding of one of them', () => {
  const part = fc.record(tokens);
  const rate = fc.nat(100_000_000);
  const price = fc.record({
    input: rate,
    cacheRead: fc.option(rate),
    cacheWrite: fc.option(rate),
    output: rate,
  });
  fc.assert(
    fc.property(part, part, price, (one, other, price) => {
      expect(
        Math.abs(costOf(addTokens(one, other), price) - costOf(one, price) - costOf(other, price)),
      ).toBeLessThanOrEqual(1);
    }),
  );
});

it('a report of limits that comes twice counts once, and no window is forgotten', () => {
  const report = arbitraryOf(PlanLimits).map((one) => PlanLimits.parse(one));
  fc.assert(
    fc.property(fc.array(report, { minLength: 1, maxLength: 5 }), (reports) => {
      const now = new Date(Date.UTC(2027, 0, 1));
      const known = reports.reduce<ReturnType<typeof mergeLimits> | null>(
        (before, one) => mergeLimits(before, one, now),
        null,
      );
      const last = reports.at(-1);
      if (last) expect(mergeLimits(known, last, now)).toEqual(known);
      const ids = new Set(reports.flatMap(({ windows }) => windows.map(({ id }) => id)));
      expect(new Set(known?.windows.map(({ id }) => id))).toEqual(ids);
    }),
  );
});
