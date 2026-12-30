import type { ComputeAdapter } from './adapter.ts';
import { createDaytonaAdapter, type DaytonaAdapterOptions } from './daytona/adapter.ts';
import { createEc2Adapter, type Ec2AdapterOptions } from './ec2/adapter.ts';
import { ComputeNotAllowedError, UnknownComputeAdapterError } from './errors.ts';
import { addressProblems, type MachineAddresses, platformIdProblem, refusingWhile } from './installation.ts';
import { createLocalAdapter, type LocalAdapterOptions } from './local/adapter.ts';
import { createRailwayAdapter, type RailwayAdapterOptions } from './railway/adapter.ts';

/** Whoever starts the process may have left out the platform ID. No adapter is made without one. */
type Configured<Options extends { platformId: string }> = Omit<Options, 'platformId'> & {
  platformId?: string | undefined;
};

export interface ComputeAdapterOptions {
  local?: LocalAdapterOptions;
  daytona?: Configured<DaytonaAdapterOptions>;
  ec2?: Configured<Ec2AdapterOptions>;
  railway?: Configured<RailwayAdapterOptions>;
  /** Required by every provider but the local one, whose machines run beside this process. */
  machineAddresses?: MachineAddresses;
}

/** `getComputeAdapter` that makes each adapter once, because adapters remember what providers told them. */
export function computeAdapters(options: ComputeAdapterOptions): (kind: string) => ComputeAdapter {
  const adapters = new Map<string, ComputeAdapter>();
  return (kind) => {
    const adapter = adapters.get(kind) ?? getComputeAdapter(kind, options);
    adapters.set(kind, adapter);
    return adapter;
  };
}

/**
 * Throws `UnknownComputeAdapterError` for a kind without an adapter, and `ComputeNotAllowedError` for
 * `local` in production, or for another one without its settings.
 */
export function getComputeAdapter(kind: string, options: ComputeAdapterOptions = {}): ComputeAdapter {
  switch (kind) {
    case 'local':
      return createLocalAdapter(options.local);
    case 'daytona':
      return remoteAdapter('Daytona', createDaytonaAdapter, options.daytona, options.machineAddresses);
    case 'aws-ec2':
      return remoteAdapter('EC2', createEc2Adapter, options.ec2, options.machineAddresses);
    case 'railway':
      return remoteAdapter('Railway', createRailwayAdapter, options.railway, options.machineAddresses);
    default:
      throw new UnknownComputeAdapterError(kind);
  }
}

/** For providers whose machines run outside this installation. */
function remoteAdapter<Options extends { platformId: string }>(
  provider: string,
  create: (options: Options) => ComputeAdapter,
  options: Configured<Options> | undefined,
  addresses: MachineAddresses | undefined,
): ComputeAdapter {
  if (!options) throw new ComputeNotAllowedError(`the ${provider} adapter is not configured`);
  const problems = addressProblems(provider, addresses);
  const { platformId } = options;
  if (platformId === undefined) throw new ComputeNotAllowedError(platformIdProblem(provider), ...problems);
  return refusingWhile(problems, create({ ...options, platformId } as Options));
}
