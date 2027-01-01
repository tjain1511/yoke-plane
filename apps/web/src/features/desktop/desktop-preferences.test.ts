import { expect, it } from 'vitest';
import { type Distance, pictureLevels, rateDistance } from './desktop-preferences.ts';

it('follows the distance, but not every wobble of it', () => {
  const seen: Distance[] = [];
  let now: Distance | null = null;
  for (const ms of [50, 90, 75, 70, 60, 210, 190, 170, 150, 260, 20]) {
    now = rateDistance(now, ms);
    seen.push(now);
  }
  expect(seen).toEqual([
    'Good',
    'Fair',
    'Fair',
    'Fair',
    'Good',
    'Slow',
    'Slow',
    'Slow',
    'Fair',
    'Slow',
    'Good',
  ]);
});

it('asks for a lighter picture the farther the machine is, unless somebody chose', () => {
  const quality = (distance: Distance | null) => pictureLevels('auto', distance).quality;
  expect([null, 'Good', 'Fair', 'Slow'].map((each) => quality(each as Distance | null))).toEqual([
    6, 6, 4, 2,
  ]);
  expect(pictureLevels('sharp', 'Slow').quality).toBe(9);
  expect(pictureLevels('light', 'Good').quality).toBe(2);
});
