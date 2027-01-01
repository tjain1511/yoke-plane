import type { ProviderRegion } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { nearestRegion, regionAdvice } from './region-advice.ts';

const region = (name: string, place: string, distanceMs: number | null): ProviderRegion => ({
  ...{ kind: 'aws-ec2', region: name, place, distanceMs },
});
const REGIONS = [
  region('us-west-2', 'Oregon', 212.4),
  region('eu-west-1', 'Ireland', 11.6),
  region('eu-west-2', 'London', 24),
  region('sa-east-1', 'São Paulo', null),
  { ...region('eu-central-fra-1', 'Frankfurt', 2), kind: 'daytona' as const },
];

it('finds the nearest region of the same provider', () => {
  expect(nearestRegion(REGIONS, 'aws-ec2')?.region).toBe('eu-west-1');
  expect(nearestRegion(REGIONS, 'railway')).toBeUndefined();
  expect(nearestRegion(undefined, 'aws-ec2')).toBeUndefined();
});

it('warns about a region that is far, and about none at all', () => {
  const advice = (name: string) => regionAdvice(REGIONS, 'aws-ec2', name);
  expect(advice('us-west-2')).toEqual({
    text: 'Oregon is about 212 ms away from the platform, which delays every key and click. The nearest is eu-west-1 (Ireland), about 12 ms.',
    isWarning: true,
  });
  expect(advice('')?.isWarning).toBe(true);
  expect(advice('eu-west-1')).toMatchObject({ isWarning: false });
  expect(advice(' eu-west-2 ')).toEqual({
    text: 'London is about 24 ms away from the platform.',
    isWarning: false,
  });
  expect(advice('ap-east-1')).toMatchObject({ isWarning: false });
  expect(advice('sa-east-1')).toBeNull();
  expect(regionAdvice(REGIONS, 'railway', '')).toBeNull();
});
