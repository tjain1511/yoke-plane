import { isPublicHost } from '@yoke/config';
import type { ComputeAdapter } from './adapter.ts';
import { ComputeNotAllowedError } from './errors.ts';

/** Addresses of this installation that programs in session machines dial, by the variable that sets them. */
export type MachineAddresses = Readonly<Record<string, string>>;

/** Judges the configured addresses only. Nothing is sent. */
export function addressProblems(provider: string, addresses: MachineAddresses | undefined): string[] {
  if (!addresses) return ['the addresses at which machines reach this installation are not configured'];
  const inside = Object.entries(addresses).flatMap(([name, address]) => {
    const url = new URL(address);
    return isPublicHost(url) ? [] : [`${name} (${url.host})`];
  });
  if (inside.length === 0) return [];
  return [
    `Machines at ${provider} run on the internet and have to connect back to this installation, but these ` +
      `addresses only work on its own computer or network: ${inside.join(', ')}. ` +
      'It needs a public address, see docs/development/hosted.md.',
  ];
}

export const platformIdProblem = (provider: string): string =>
  `YOKE_PLATFORM_ID is not set. It marks the machines that this installation makes at ${provider}, so that ` +
  'it never destroys those of another one. Set it to a name of your own, the same for the api and the worker.';

/**
 * The adapter, refusing to check a profile or make a machine while there are problems. Everything else
 * still works, so that machines from before a change of the configuration can be destroyed.
 */
export function refusingWhile(problems: string[], adapter: ComputeAdapter): ComputeAdapter {
  if (problems.length === 0) return adapter;
  return {
    ...adapter,
    validateProfile: () => Promise.resolve({ ok: false, problems }),
    create: () => Promise.reject(new ComputeNotAllowedError(...problems)),
  };
}
