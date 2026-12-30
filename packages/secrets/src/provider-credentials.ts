import type { ProviderProfile, TenantScope, Trx } from '@yoke/db';
import { z } from 'zod';
import type { SecretRef, SecretStore, SecretUse } from './store.ts';

/** Named as the provider's compute adapter expects them, for example `{ apiKey }`. */
export type ProviderCredentialValues = Record<string, string>;

const Values = z.record(z.string(), z.string());

/** Stores the credentials of a provider profile as one secret. */
export const putProviderCredentials = (
  store: SecretStore,
  trx: Trx,
  tenant: TenantScope,
  { name, values }: { name: string; values: Readonly<ProviderCredentialValues> },
): Promise<SecretRef> =>
  store.put(trx, tenant, { kind: 'provider.credentials', name, value: JSON.stringify(values) });

/** The credentials of a profile version for one use of the provider. None when none are stored. */
export async function resolveProviderCredentials(
  store: SecretStore,
  trx: Trx,
  tenant: TenantScope,
  profile: Pick<ProviderProfile, 'id' | 'version' | 'credentialSecretId'>,
  use: Omit<SecretUse, 'context'>,
): Promise<ProviderCredentialValues> {
  if (profile.credentialSecretId === null) return {};
  const context = { profileId: profile.id, profileVersion: String(profile.version) };
  const value = await store.resolve(trx, tenant, profile.credentialSecretId, { ...use, context });
  return Values.parse(JSON.parse(value));
}
