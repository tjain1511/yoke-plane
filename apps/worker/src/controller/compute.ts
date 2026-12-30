import type { ComputeAdapter, MachineObservation, MachineRef, ProviderContext } from '@yoke/compute-adapters';
import {
  getProviderProfileVersion,
  type Machine,
  type ProviderProfile,
  type TenantScope,
  withTenant,
} from '@yoke/db';
import { z } from 'zod';
import type { CredentialPurpose } from './credentials.ts';
import type { ControllerDeps } from './deps.ts';

const StoredRef = z.object({ machineKey: z.string(), providerId: z.string() });

export interface Compute {
  adapter: ComputeAdapter;
  ctx: ProviderContext;
}

/** The adapter for a profile version, with that version's credentials. */
export async function computeForProfile(
  deps: ControllerDeps,
  tenant: TenantScope,
  profile: ProviderProfile,
  purpose: CredentialPurpose = 'provider.use',
): Promise<Compute> {
  const adapter = deps.adapterFor(profile.kind);
  const { id, kind, config } = profile;
  const credentials = await deps.credentials.resolve(tenant, profile, purpose);
  return { adapter, ctx: { profile: { id, kind, config }, credentials } };
}

/** The provider a machine was launched on, configured as it was then. */
export async function computeFor(
  deps: ControllerDeps,
  tenant: TenantScope,
  machine: Pick<Machine, 'profileVersionId'>,
  purpose?: CredentialPurpose,
): Promise<Compute> {
  const profile = await withTenant(deps.db, tenant, (trx) =>
    getProviderProfileVersion(trx, tenant, machine.profileVersionId),
  );
  if (!profile) throw new Error(`provider profile version ${machine.profileVersionId} does not exist`);
  return computeForProfile(deps, tenant, profile, purpose);
}

/** What the provider has under this machine's key, also when its reference was never recorded. */
export async function observe(
  { adapter, ctx }: Compute,
  machine: Pick<Machine, 'machineKey' | 'providerRef'>,
): Promise<MachineObservation | null> {
  if (machine.providerRef) return adapter.get(ctx, StoredRef.parse(machine.providerRef));
  for await (const found of adapter.list(ctx)) {
    if (found.ref.machineKey === machine.machineKey) return found;
  }
  return null;
}

export function storedRef(machine: Machine): MachineRef {
  return StoredRef.parse(machine.providerRef);
}

/** A machine is still there after it was destroyed without an error. */
export class MachineStillListedError extends Error {
  override readonly name = 'MachineStillListedError';
  constructor(ref: MachineRef) {
    super(`the provider still lists machine ${ref.machineKey}`);
  }
}

/** Destroys a machine and checks that it is gone. Throws while the provider still shows it. */
export async function destroyAndVerify({ adapter, ctx }: Compute, ref: MachineRef): Promise<void> {
  await adapter.destroy(ctx, ref);
  if (await adapter.get(ctx, ref)) throw new MachineStillListedError(ref);
}
