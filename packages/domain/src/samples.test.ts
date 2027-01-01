import { expect, it } from 'vitest';
import { Samples } from './samples.ts';

it('tells the middle and the slow end of the last measurements', () => {
  const samples = new Samples(100);
  expect([samples.at(0.5), samples.summary]).toEqual([null, undefined]);
  for (let value = 1000; value > 0; value--) samples.add(value);
  // Only the last hundred, whatever their order.
  expect(samples.summary).toEqual({ p50: 51, p95: 96, count: 1000 });
  expect(samples.at(0)).toBe(1);
});
