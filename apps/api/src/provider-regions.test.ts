import { expect, it, vi } from 'vitest';
import { ProviderRegions } from './provider-regions.ts';

it('puts the nearest region first and measures once for everybody', async () => {
  const measure = vi.fn((host: string) =>
    Promise.resolve(host.includes('eu-west-1') ? 12 : host.includes('us-') ? null : 150),
  );
  const regions = new ProviderRegions(measure);
  const [first, again] = await Promise.all([regions.list(), regions.list()]);
  expect(again).toEqual(first);
  expect(first.find(({ kind }) => kind === 'aws-ec2')).toEqual({
    ...{ kind: 'aws-ec2', region: 'eu-west-1', place: 'Ireland', distanceMs: 12 },
  });
  expect(first.find(({ kind }) => kind === 'daytona')?.region).toBe('eu-central-fra-1');
  expect(first.at(-1)?.distanceMs).toBeNull();
  // One address can stand for regions of several providers.
  expect(measure).toHaveBeenCalledTimes(new Set(measure.mock.calls.map(([host]) => host)).size);
});

it('also measures a region of AWS that is not in the list but in use', async () => {
  const regions = new ProviderRegions((host) => Promise.resolve(host.includes('eu-south-2') ? 1 : 50));
  expect((await regions.list(['eu-south-2', 'eu-west-1']))[0]).toEqual({
    ...{ kind: 'aws-ec2', region: 'eu-south-2', place: 'eu-south-2', distanceMs: 1 },
  });
});

it('asks again after nothing could be reached', async () => {
  let ms: number | null = null;
  const regions = new ProviderRegions(() => Promise.resolve(ms));
  expect((await regions.list()).every(({ distanceMs }) => distanceMs === null)).toBe(true);
  ms = 5;
  expect((await regions.list()).every(({ distanceMs }) => distanceMs === 5)).toBe(true);
});
