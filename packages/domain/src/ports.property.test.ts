import { fc } from '@yoke/contracts/testing';
import { expect, it } from 'vitest';
import { coversPorts } from './ports.ts';

it('a list of ports allows a port or a range only when each port of it is allowed', () => {
  const port = fc.integer({ min: 1, max: 40 });
  const range = fc.tuple(port, port).map(([a, b]): [number, number] => [Math.min(a, b), Math.max(a, b)]);
  const textOf = ([low, high]: readonly [number, number]) =>
    low === high ? String(low) : `${String(low)}-${String(high)}`;
  const has = (ranges: readonly (readonly [number, number])[], one: number) =>
    ranges.some(([low, high]) => low <= one && one <= high);
  fc.assert(
    fc.property(fc.array(range), range, port, (ranges, wanted, one) => {
      const list = ranges.map(textOf);
      expect(coversPorts(list, String(one))).toBe(has(ranges, one));
      const [low, high] = wanted;
      const all = Array.from({ length: high - low + 1 }, (_, index) => low + index);
      if (coversPorts(list, textOf(wanted))) expect(all.every((each) => has(ranges, each))).toBe(true);
    }),
  );
});
