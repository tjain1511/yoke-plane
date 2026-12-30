import { createHash } from 'node:crypto';
import {
  appendAudit,
  getSecretMetadata,
  insertSecret,
  listSecretsNotOnKey,
  lockSecret,
  newId,
  openSealedSecret,
  replaceSecretValue,
  replaceWrappedKey,
  revokeSecret,
  type SecretMetadata,
  type TenantScope,
  type Trx,
} from '@yoke/db';
import type { Clock } from '@yoke/domain';
import { open, rewrapKey, seal } from './envelope.ts';
import { SecretUnavailableError } from './errors.ts';
import type { Keyring } from './keyring.ts';

/** The opaque ID that other tables hold instead of a value. */
export type SecretRef = string;

export interface NewSecret {
  /** What it is for, for example `provider.credentials`. */
  kind: string;
  /** Shown to users. */
  name: string;
  value: string;
  /** The user whose own secret it is. Leave it out for one of the organization. */
  ownerUserId?: string;
}

/** Why a value is needed. Goes into the audit log with every resolution. */
export interface SecretUse {
  purpose: string;
  /** The user on whose request it happens. The platform itself when left out. */
  userId?: string;
  /** IDs of what the value is used for. */
  context: Readonly<Record<string, string>>;
  /** Leaves the audit log alone. Only for a use that repeats one that was audited a short while ago. */
  repeated?: boolean;
}

export interface RewrapReport {
  rewrapped: number;
  /** Their key is missing from the keyring, or they are damaged. */
  unreadable: number;
}

/**
 * Keeps secrets of a tenant. Every method works in the caller's transaction, so a secret and the row
 * that refers to it are stored together or not at all.
 */
export interface SecretStore {
  put(trx: Trx, tenant: TenantScope, secret: NewSecret): Promise<SecretRef>;
  /** Replaces the value; the old one is gone. Throws `SecretUnavailableError` when revoked. */
  rotate(trx: Trx, tenant: TenantScope, ref: SecretRef, value: string): Promise<SecretMetadata>;
  /**
   * The only way to the plain value. For the moment of use: never store, log or return it. Audits
   * the use, and a refusal too if the caller commits after catching the `SecretUnavailableError`.
   */
  resolve(trx: Trx, tenant: TenantScope, ref: SecretRef, use: SecretUse): Promise<string>;
  /** Deletes the value for good. Idempotent. */
  revoke(trx: Trx, tenant: TenantScope, ref: SecretRef): Promise<void>;
  describe(trx: Trx, tenant: TenantScope, ref: SecretRef): Promise<SecretMetadata | undefined>;
  /** Moves every secret of the tenant to the current key-encryption key. Values do not change. */
  rewrap(trx: Trx, tenant: TenantScope): Promise<RewrapReport>;
}

const REWRAP_PAGE = 100;

const fingerprintOf = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 8);

/** Envelope encryption in PostgreSQL. See ADR 0011. */
export function createSecretStore({ keyring, clock }: { keyring: Keyring; clock: Clock }): SecretStore {
  return {
    async put(trx, { organizationId }, { kind, name, value, ownerUserId = null }) {
      const id = newId();
      const version = 1;
      const sealed = seal(keyring, { organizationId, secretId: id, version }, value);
      const fingerprint = fingerprintOf(value);
      const secret = { id, ownerUserId, kind, name, version, fingerprint, sealed, now: clock.now() };
      await insertSecret(trx, { organizationId }, secret);
      return id;
    },

    async rotate(trx, tenant, ref, value) {
      const { organizationId } = tenant;
      const current = await lockSecret(trx, tenant, ref);
      if (!current || current.revokedAt) throw new SecretUnavailableError('missing');
      const change = {
        id: ref,
        version: current.version + 1,
        fingerprint: fingerprintOf(value),
        now: clock.now(),
      };
      const sealed = seal(keyring, { organizationId, secretId: ref, version: change.version }, value);
      await replaceSecretValue(trx, tenant, { ...change, sealed });
      const { version, fingerprint, now: rotatedAt } = change;
      return { ...current, version, fingerprint, rotatedAt };
    },

    async resolve(trx, tenant, ref, { purpose, userId, context, repeated = false }) {
      const now = clock.now();
      const audit = async (outcome: 'ok' | 'failed', extra: Record<string, unknown>) => {
        if (repeated) return;
        await appendAudit(trx, tenant, {
          at: now,
          actorUserId: userId ?? null,
          actorKind: userId === undefined ? 'system' : 'user',
          action: 'secret.resolve',
          targetType: 'secret',
          targetId: ref,
          outcome,
          detail: { ...context, purpose, ...extra },
        });
      };
      try {
        const sealed = await openSealedSecret(trx, tenant, { id: ref, now });
        if (!sealed) throw new SecretUnavailableError('missing');
        const { organizationId } = tenant;
        const { version } = sealed;
        const value = open(keyring, { organizationId, secretId: ref, version }, sealed);
        await audit('ok', { version });
        return value;
      } catch (error) {
        if (error instanceof SecretUnavailableError) await audit('failed', { reason: error.reason });
        throw error;
      }
    },

    revoke: (trx, tenant, ref) => revokeSecret(trx, tenant, { id: ref, now: clock.now() }),

    describe: (trx, tenant, ref) => getSecretMetadata(trx, tenant, ref),

    async rewrap(trx, tenant) {
      const { organizationId } = tenant;
      const report: RewrapReport = { rewrapped: 0, unreadable: 0 };
      let after: string | null = null;
      for (;;) {
        const query = { keyId: keyring.currentKeyId, after, limit: REWRAP_PAGE };
        const secrets = await listSecretsNotOnKey(trx, tenant, query);
        for (const { id, version, ...sealed } of secrets) {
          after = id;
          try {
            const rewrapped = rewrapKey(keyring, { organizationId, secretId: id, version }, sealed);
            await replaceWrappedKey(trx, tenant, { id, version, ...rewrapped });
            report.rewrapped++;
          } catch (error) {
            if (!(error instanceof SecretUnavailableError)) throw error;
            report.unreadable++;
          }
        }
        if (secrets.length < REWRAP_PAGE) return report;
      }
    },
  };
}
