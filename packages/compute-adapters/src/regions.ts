import { once } from 'node:events';
import { connect } from 'node:net';
import { AwsEc2ProviderConfig } from '@yoke/contracts';

/** A place where a provider runs machines. */
export interface Region {
  /** What the profile's `region` says. */
  region: string;
  place: string;
  /**
   * A public address there, which tells how far away it is. Only Amazon has one for each region, so for the
   * others it is the one of Amazon next to it, and the distance is an estimate.
   */
  near: string;
}

const amazon = (region: string): string => `ec2.${region}.amazonaws.com`;
const at = (region: string, place: string, near: string): Region => ({ region, place, near: amazon(near) });

/** Any region of AWS. Its name is checked, because it becomes part of an address. */
export const amazonRegion = (region: string): Region =>
  at(AwsEc2ProviderConfig.shape.region.parse(region), region, region);

/**
 * The regions to offer for a new profile. Not all there are: a provider may open others, and an account may be
 * limited to some. Any region can be typed in.
 */
export const REGIONS: Record<'aws-ec2' | 'daytona' | 'railway', readonly Region[]> = {
  // Only ones that an AWS account has without asking.
  'aws-ec2': (
    [
      ['ap-northeast-1', 'Tokyo'],
      ['ap-northeast-2', 'Seoul'],
      ['ap-northeast-3', 'Osaka'],
      ['ap-southeast-1', 'Singapore'],
      ['ap-southeast-2', 'Sydney'],
      ['ca-central-1', 'Canada'],
      ['eu-central-1', 'Frankfurt'],
      ['eu-north-1', 'Stockholm'],
      ['eu-west-1', 'Ireland'],
      ['eu-west-2', 'London'],
      ['eu-west-3', 'Paris'],
      ['sa-east-1', 'São Paulo'],
      ['us-east-1', 'Virginia'],
      ['us-east-2', 'Ohio'],
      ['us-west-1', 'California'],
      ['us-west-2', 'Oregon'],
    ] as const
  ).map(([region, place]) => at(region, place, region)),
  // It lists more than it can start a Linux machine in, without saying so.
  daytona: [
    at('us-east-ash-1', 'Virginia', 'us-east-1'),
    at('us-west-pdx-1', 'Oregon', 'us-west-2'),
    at('eu-central-fra-1', 'Frankfurt', 'eu-central-1'),
  ],
  railway: [
    at('us-west2', 'California', 'us-west-1'),
    at('us-east4-eqdc4a', 'Virginia', 'us-east-1'),
    at('europe-west4-drams3a', 'Amsterdam', 'eu-central-1'),
    at('asia-southeast1-eqsg3a', 'Singapore', 'ap-southeast-1'),
  ],
};

const LIMIT_MS = 2_000;
/** The first connection also looks up the name. */
const TRIES = 3;

/** The shortest of a few round trips to a public address, in milliseconds. Null when it cannot be reached. */
export async function roundTrip(host: string, port = 443): Promise<number | null> {
  let best: number | null = null;
  for (let count = 0; count < TRIES; count++) {
    const socket = connect({ host, port });
    let since = performance.now();
    socket.once('lookup', () => {
      since = performance.now();
    });
    try {
      await once(socket, 'connect', { signal: AbortSignal.timeout(LIMIT_MS) });
      best = Math.min(best ?? Infinity, performance.now() - since);
    } catch {
      return best;
    } finally {
      socket.on('error', () => undefined);
      socket.destroy();
    }
  }
  return best;
}
