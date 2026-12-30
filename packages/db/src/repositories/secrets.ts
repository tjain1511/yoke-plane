import { sql } from 'kysely';
import type { Db } from '../client.ts';
import type { TenantScope, Trx } from '../tenancy.ts';

/** Everything about a secret except its value. */
export interface SecretMetadata {
  id: string;
  /** Null for a secret of the organization. */
  ownerUserId: string | null;
  /** What it is for, for example `provider.credentials`. */
  kind: string;
  name: string;
  version: number;
  /** First 8 hex digits of the SHA-256 of the value. */
  fingerprint: string;
  createdAt: Date;
  rotatedAt: Date | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

/** An encrypted value as it is stored. Only packages/secrets makes and opens these. */
export interface SealedSecret {
  keyId: string;
  wrappedKey: Buffer;
  nonce: Buffer;
  ciphertext: Buffer;
}

const metadata = (trx: Trx, tenant: TenantScope) =>
  trx
    .selectFrom('secrets')
    .select([
      'id',
      'owner_user_id as ownerUserId',
      'kind',
      'name',
      'version',
      'fingerprint',
      'created_at as createdAt',
      'rotated_at as rotatedAt',
      'last_used_at as lastUsedAt',
      'revoked_at as revokedAt',
    ])
    .where('organization_id', '=', tenant.organizationId);

export const getSecretMetadata = (
  trx: Trx,
  tenant: TenantScope,
  secretId: string,
): Promise<SecretMetadata | undefined> => metadata(trx, tenant).where('id', '=', secretId).executeTakeFirst();

/** `getSecretMetadata`, holding the row until the transaction ends. */
export const lockSecret = (
  trx: Trx,
  tenant: TenantScope,
  secretId: string,
): Promise<SecretMetadata | undefined> =>
  metadata(trx, tenant).where('id', '=', secretId).forNoKeyUpdate().executeTakeFirst();

export async function insertSecret(
  trx: Trx,
  tenant: TenantScope,
  secret: Pick<SecretMetadata, 'id' | 'ownerUserId' | 'kind' | 'name' | 'version' | 'fingerprint'> & {
    sealed: SealedSecret;
    now: Date;
  },
): Promise<void> {
  await trx
    .insertInto('secrets')
    .values({
      id: secret.id,
      organization_id: tenant.organizationId,
      owner_user_id: secret.ownerUserId,
      kind: secret.kind,
      name: secret.name,
      version: secret.version,
      fingerprint: secret.fingerprint,
      created_at: secret.now,
      ...sealedColumns(secret.sealed),
    })
    .execute();
}

/** Replaces the value. Lock the secret first; `version` is the new one. */
export async function replaceSecretValue(
  trx: Trx,
  tenant: TenantScope,
  change: { id: string; version: number; fingerprint: string; sealed: SealedSecret; now: Date },
): Promise<void> {
  await trx
    .updateTable('secrets')
    .set({
      version: change.version,
      fingerprint: change.fingerprint,
      rotated_at: change.now,
      ...sealedColumns(change.sealed),
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', change.id)
    .where('revoked_at', 'is', null)
    .execute();
}

/** Deletes the value and keeps the row, which other rows refer to. Idempotent. */
export async function revokeSecret(
  trx: Trx,
  tenant: TenantScope,
  { id, now }: { id: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('secrets')
    .set({ revoked_at: now, ciphertext: Buffer.alloc(0), wrapped_key: Buffer.alloc(0) })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .where('revoked_at', 'is', null)
    .execute();
}

/** The sealed value, and a record that it was used. Undefined when revoked or not this tenant's. */
export async function openSealedSecret(
  trx: Trx,
  tenant: TenantScope,
  { id, now }: { id: string; now: Date },
): Promise<(SealedSecret & { version: number }) | undefined> {
  // The function reads the tenant from the transaction. This makes a wrong `tenant` fail as well.
  if (!(await getSecretMetadata(trx, tenant, id))) return undefined;
  const { rows } = await sql<SealedSecret & { version: number }>`
    select version, key_id as "keyId", wrapped_key as "wrappedKey", nonce, ciphertext
    from open_secret(${id}, ${now})`.execute(trx);
  return rows[0];
}

/** Secrets whose data key is not wrapped by `keyId`, ordered by ID. */
export async function listSecretsNotOnKey(
  trx: Trx,
  tenant: TenantScope,
  { keyId, after, limit }: { keyId: string; after: string | null; limit: number },
): Promise<{ id: string; version: number; keyId: string; wrappedKey: Buffer }[]> {
  return trx
    .selectFrom('secrets')
    .select(['id', 'version', 'key_id as keyId', 'wrapped_key as wrappedKey'])
    .where('organization_id', '=', tenant.organizationId)
    .where('revoked_at', 'is', null)
    .where('key_id', '!=', keyId)
    .$if(after !== null, (query) => query.where('id', '>', after))
    .orderBy('id')
    .limit(limit)
    .execute();
}

/** Stores a data key wrapped anew. Does nothing when the secret was rotated or revoked meanwhile. */
export async function replaceWrappedKey(
  trx: Trx,
  tenant: TenantScope,
  change: { id: string; version: number; keyId: string; wrappedKey: Buffer },
): Promise<void> {
  await trx
    .updateTable('secrets')
    .set({ key_id: change.keyId, wrapped_key: change.wrappedKey })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', change.id)
    .where('version', '=', change.version)
    .where('revoked_at', 'is', null)
    .execute();
}

/** Cross-tenant: the ID of every organization, in order. */
export async function listOrganizationRefs(
  db: Db,
  { after = null, limit = 500 }: { after?: string | null; limit?: number } = {},
): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`select id from organization_refs(${after}, ${limit})`.execute(
    db,
  );
  return rows.map(({ id }) => id);
}

const sealedColumns = ({ keyId, wrappedKey, nonce, ciphertext }: SealedSecret) => ({
  key_id: keyId,
  wrapped_key: wrappedKey,
  nonce,
  ciphertext,
});
