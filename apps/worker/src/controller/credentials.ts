import { type Db, type ProviderProfile, type TenantScope, withTenant } from '@yoke/db';
import type { Clock } from '@yoke/domain';
import {
  type ProviderCredentialValues,
  resolveProviderCredentials,
  type SecretStore,
  SecretUnavailableError,
} from '@yoke/secrets';

/**
 * - `provider.use`: something is done for a session. Read from the store and audited every time.
 * - `reconcile`: the reconciler looks at the provider, every minute and for every profile.
 */
export type CredentialPurpose = 'provider.use' | 'reconcile';

/** Finds the secrets of one provider profile version. A rotation applies to the next use. */
export interface CredentialResolver {
  /** Named as the provider's adapter expects them. A credential that does not exist is left out. */
  resolve(
    tenant: TenantScope,
    profileVersion: ProviderProfile,
    purpose: CredentialPurpose,
  ): Promise<ProviderCredentialValues>;
}

export interface StoredCredentialsOptions {
  db: Db;
  secrets: SecretStore;
  clock: Clock;
  /** How long a value read for `reconcile` stays in memory for the next pass. */
  cacheSeconds: number;
}

const AUDIT_INTERVAL_MS = 3_600_000;

/** Reads what a profile has in the secret store. */
export function storedCredentials(options: StoredCredentialsOptions): CredentialResolver {
  const { db, secrets, clock, cacheSeconds } = options;
  /** By secret, so a rotated value replaces the one before it. */
  const known = new Map<string, { version: number; values: ProviderCredentialValues; until: number }>();
  /** When a use for `reconcile` was last audited, by secret, version and whether it is revoked. */
  const audited = new Map<string, number>();

  const forget = (now: number) => {
    for (const [id, { until }] of known) if (until <= now) known.delete(id);
    for (const [key, at] of audited) if (now - at >= AUDIT_INTERVAL_MS) audited.delete(key);
  };

  return {
    async resolve(tenant, profile, purpose) {
      const { credentialSecretId: secretId } = profile;
      if (secretId === null) return {};
      const now = clock.now().getTime();
      forget(now);
      const found = await withTenant(db, tenant, async (trx) => {
        // Asked every time, so that a rotation or revocation counts at once in every worker.
        const secret = purpose === 'reconcile' ? await secrets.describe(trx, tenant, secretId) : undefined;
        const cached = known.get(secretId);
        if (secret && !secret.revokedAt && cached?.version === secret.version) return cached.values;
        const key = secret && `${secretId}:${String(secret.version)}:${String(secret.revokedAt !== null)}`;
        const repeated = key !== undefined && audited.has(key);
        try {
          const values = await resolveProviderCredentials(secrets, trx, tenant, profile, {
            purpose,
            repeated,
          });
          if (secret)
            known.set(secretId, { version: secret.version, values, until: now + cacheSeconds * 1000 });
          return values;
        } catch (error) {
          // Returned, not thrown, so that the refusal stays in the audit log.
          if (error instanceof SecretUnavailableError) {
            known.delete(secretId);
            return error;
          }
          throw error;
        } finally {
          if (key !== undefined && !repeated) audited.set(key, now);
        }
      });
      if (found instanceof SecretUnavailableError) throw found;
      return found;
    },
  };
}

export interface EnvironmentCredentialsOptions {
  env: Readonly<Record<string, string | undefined>>;
  /**
   * The only variables a profile may name. Without this limit, whoever edits a profile could have
   * any secret of the worker sent to an address of their choice.
   */
  allowed: readonly string[];
}

/**
 * DEVELOPMENT ONLY. A profile without stored credentials may name variables of the worker: its
 * setting `apiKeyEnv: "DAYTONA_API_KEY"` becomes the credential `apiKey`.
 */
export function environmentCredentials({ env, allowed }: EnvironmentCredentialsOptions): CredentialResolver {
  return {
    resolve: (_tenant, { config }) => {
      const credentials: Record<string, string> = {};
      for (const [setting, variable] of Object.entries(config)) {
        if (!setting.endsWith('Env') || typeof variable !== 'string') continue;
        const value = allowed.includes(variable) ? env[variable] : undefined;
        if (value) credentials[setting.slice(0, -'Env'.length)] = value;
      }
      return Promise.resolve(credentials);
    },
  };
}

/** Uses `stored` for every profile that has stored credentials, and `fallback` for the others. */
export const withFallback = (
  stored: CredentialResolver,
  fallback: CredentialResolver,
): CredentialResolver => ({
  resolve: (tenant, profile, purpose) =>
    (profile.credentialSecretId === null ? fallback : stored).resolve(tenant, profile, purpose),
});
