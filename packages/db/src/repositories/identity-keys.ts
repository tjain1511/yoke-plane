import type { Db } from '../client.ts';
import { toJson } from '../values.ts';
import { withAdvisoryLock } from '../locks.ts';
import type { SealedSecret } from './secrets.ts';

/** A key pair with which the installation signs identity tokens. The private key is sealed. */
export interface IdentityKeyRecord {
  id: string;
  publicJwk: Record<string, string>;
  sealed: SealedSecret;
  createdAt: Date;
}

/** Newest first. The first one signs, all of them are published. */
export async function listIdentityKeys(db: Db): Promise<IdentityKeyRecord[]> {
  const rows = await db
    .selectFrom('identity_keys')
    .selectAll()
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  return rows.map((row) => ({
    id: row.id,
    publicJwk: row.public_jwk,
    sealed: {
      keyId: row.key_id,
      wrappedKey: row.wrapped_key,
      nonce: row.nonce,
      ciphertext: row.ciphertext,
    },
    createdAt: row.created_at,
  }));
}

/** Stores the first key. Does nothing when another process is doing the same or did: list them again. */
export async function createFirstIdentityKey(db: Db, key: IdentityKeyRecord): Promise<void> {
  await withAdvisoryLock(db, 'yoke.identity_keys', async () => {
    if ((await listIdentityKeys(db)).length > 0) return;
    await db
      .insertInto('identity_keys')
      .values({
        id: key.id,
        public_jwk: toJson(key.publicJwk),
        key_id: key.sealed.keyId,
        wrapped_key: key.sealed.wrappedKey,
        nonce: key.sealed.nonce,
        ciphertext: key.sealed.ciphertext,
        created_at: key.createdAt,
      })
      .execute();
  });
}

/** After a change of the key-encryption key. The key pair stays the same. */
export async function rewrapIdentityKey(
  db: Db,
  id: string,
  { keyId, wrappedKey }: Pick<SealedSecret, 'keyId' | 'wrappedKey'>,
): Promise<void> {
  await db
    .updateTable('identity_keys')
    .set({ key_id: keyId, wrapped_key: wrappedKey })
    .where('id', '=', id)
    .execute();
}
