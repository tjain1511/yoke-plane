import { once } from 'node:events';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { AwsEc2ProviderConfig, DaytonaProviderConfig } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { amazonRegion, REGIONS, roundTrip } from './regions.ts';

it('offers regions that a profile can have, each once', () => {
  for (const { region } of REGIONS['aws-ec2'])
    expect(AwsEc2ProviderConfig.parse({ region })).toEqual({ region });
  for (const { region } of REGIONS.daytona)
    expect(DaytonaProviderConfig.parse({ region })).toEqual({ region });
  for (const regions of Object.values(REGIONS)) {
    expect(new Set(regions.map(({ region }) => region)).size).toBe(regions.length);
  }
});

it('takes no region of AWS that is an address of something else', () => {
  expect(amazonRegion('eu-south-2').near).toBe('ec2.eu-south-2.amazonaws.com');
  expect(() => amazonRegion('example.test/')).toThrow();
});

it('measures the way to an address, and says nothing about one that does not answer', async () => {
  const server = createServer((socket) => socket.destroy()).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  expect(await roundTrip('127.0.0.1', port)).toBeLessThan(1_000);
  server.close();
  await once(server, 'close');
  expect(await roundTrip('127.0.0.1', port)).toBeNull();
});
