import {
  type ComputeKind,
  HarnessKind,
  type MachineOutline,
  type MachineSize,
  type ProviderProfileView,
  type Session,
  type SizeRange,
} from '@yoke/contracts';
import { z } from 'zod';
import { formatDuration } from '../../lib/format.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';

export const PROVIDER_NAMES: Record<ComputeKind, string> = {
  local: 'Local',
  daytona: 'Daytona',
  'aws-ec2': 'AWS EC2',
  railway: 'Railway',
};

/** The name alone, for where something else says the kind. */
export const providerName = ({ kind, name }: NonNullable<Session['provider']>): string =>
  name.toLowerCase() === PROVIDER_NAMES[kind].toLowerCase() ? PROVIDER_NAMES[kind] : name;

/** "Daytona: team-eu", or only "Local" when the name says no more than the kind. */
export const providerTitle = (provider: NonNullable<Session['provider']>): string => {
  const kind = PROVIDER_NAMES[provider.kind];
  const name = providerName(provider);
  return name === kind ? kind : `${kind}: ${name}`;
};

/** What the adapter found out when it validated the profile. Anything may be missing. */
const Capabilities = z.object({
  isolation: z.enum(['vm', 'microvm', 'process']).optional().catch(undefined),
  pause: z.enum(['memory', 'disk', 'none']).optional().catch(undefined),
  maxLifetimeSeconds: z.number().nullish().catch(undefined),
  maxCpu: z.number().nullish().catch(undefined),
  maxMemoryMib: z.number().nullish().catch(undefined),
  /** Null when nobody knows, as with an image of the user's own. */
  harnesses: z.array(HarnessKind).nullish().catch(undefined),
});
type Capabilities = z.infer<typeof Capabilities>;

const ISOLATION: Record<NonNullable<Capabilities['isolation']>, string> = {
  vm: 'Virtual machine',
  microvm: 'MicroVM',
  process: 'None, runs as a process',
};
const PAUSE: Record<NonNullable<Capabilities['pause']>, string> = {
  memory: 'Keeps memory and disk',
  disk: 'Keeps the disk',
  none: 'Not possible, idle machines are destroyed',
};

export const formatMemory = (mib: number): string =>
  mib >= 1024 ? `${String(Number((mib / 1024).toFixed(1)))} GiB` : `${String(mib)} MiB`;

/** "128 vCPU, 32 GiB of memory, 512 GiB of disk" */
export const describeSize = ({ vcpus, memoryMib, diskMib }: Omit<MachineSize, 'guaranteed'>): string =>
  [
    `${String(vcpus)} vCPU`,
    `${formatMemory(memoryMib)} of memory`,
    diskMib !== null && `${formatMemory(diskMib)} of disk`,
  ]
    .filter(Boolean)
    .join(', ');

/** "4 to 64 GiB", "from 2 vCPU" for what is guaranteed when nobody knows the most, or "2 vCPU". */
function rangeText({ min, max }: SizeRange = {}, format: (value: number) => string): string {
  if (min === undefined) return max === undefined ? '' : `up to ${format(max)}`;
  const least = format(min);
  if (max === undefined) return `from ${least}`;
  const most = format(max);
  if (least === most) return most;
  const [value = '', unit = ''] = least.split(' ');
  return `${most.endsWith(` ${unit}`) ? value : least} to ${most}`;
}

/** "2 vCPU · 8 GiB · 64 GiB disk · eu-west-1", with what is known. Empty when nothing is. */
export const outlineText = ({ region, instanceType, vcpus, memoryMib, diskMib }: MachineOutline): string => {
  const disk = rangeText(diskMib, formatMemory);
  return [
    instanceType,
    rangeText(vcpus, (count) => `${String(count)} vCPU`),
    rangeText(memoryMib, formatMemory),
    disk && `${disk} disk`,
    region,
  ]
    .filter(Boolean)
    .join(' · ');
};

export interface CapabilityFact {
  name: string;
  value: string;
}

export function capabilityFacts(profile: Pick<ProviderProfileView, 'capabilities'>): CapabilityFact[] {
  const known = Capabilities.parse(profile.capabilities);
  const { isolation, pause, maxLifetimeSeconds, maxCpu, maxMemoryMib, harnesses } = known;
  const largest = [
    maxCpu != null && `${String(maxCpu)} CPU`,
    maxMemoryMib != null && formatMemory(maxMemoryMib),
  ].filter(Boolean);
  return [
    isolation && { name: 'Isolation', value: ISOLATION[isolation] },
    pause && { name: 'Pause', value: PAUSE[pause] },
    // The provider's own timer is a backstop, which the platform renews while a session lives.
    maxLifetimeSeconds != null && {
      name: 'Provider’s own timer',
      value: `At most ${formatDuration(maxLifetimeSeconds)}, renewed while a session lives`,
    },
    largest.length > 0 && { name: 'Largest machine', value: largest.join(', ') },
    harnesses && {
      name: 'Harnesses',
      value: harnesses.map((kind) => HARNESS_NAMES[kind]).join(', ') || 'None installed',
    },
  ].filter((fact): fact is CapabilityFact => Boolean(fact));
}

/** Where the size itself is known, the largest one that the account allows would only confuse. */
export const factsBesideOutline = (
  profile: Pick<ProviderProfileView, 'capabilities' | 'machine'>,
): CapabilityFact[] =>
  capabilityFacts(profile).filter(
    ({ name }) => name !== 'Largest machine' || profile.machine.vcpus === undefined,
  );

/** Why a session with this harness cannot run there, or null. The API decides again. */
export function providerProblem(
  profile: Pick<ProviderProfileView, 'capabilities'>,
  harness: HarnessKind,
): string | null {
  const { harnesses } = Capabilities.parse(profile.capabilities);
  // The scripted harness is part of the runtime.
  if (harness === 'fake' || !harnesses || harnesses.includes(harness)) return null;
  return `does not have ${HARNESS_NAMES[harness]}`;
}
