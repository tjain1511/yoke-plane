import type { SshKey } from '@yoke/contracts';
import type { Selectable } from 'kysely';
import type { Db } from '../client.ts';
import type { Database } from '../schema.ts';
import type { Trx } from '../tenancy.ts';
import { isoOrNull, newId } from '../values.ts';
import { notifyRightsChange } from './rights-changes.ts';

/** Keys belong to a person, in every organization, like their sign-ins. */
const toSshKey = (row: Selectable<Database['user_ssh_keys']>): SshKey => ({
  id: row.id,
  name: row.name,
  type: row.type,
  fingerprint: row.fingerprint,
  createdAt: row.created_at.toISOString(),
  lastUsedAt: isoOrNull(row.last_used_at),
});

export async function listSshKeys(db: Db, userId: string): Promise<SshKey[]> {
  const rows = await db
    .selectFrom('user_ssh_keys')
    .selectAll()
    .where('user_id', '=', userId)
    .where('removed_at', 'is', null)
    .orderBy('id')
    .execute();
  return rows.map(toSshKey);
}

export async function hasSshKey(db: Db | Trx, userId: string): Promise<boolean> {
  const row = await db
    .selectFrom('user_ssh_keys')
    .select('id')
    .where('user_id', '=', userId)
    .where('removed_at', 'is', null)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/** Undefined when the person has it already. */
export async function addSshKey(
  db: Db,
  input: { userId: string; name: string; type: string; publicKey: string; fingerprint: string; now: Date },
): Promise<SshKey | undefined> {
  const row = await db
    .insertInto('user_ssh_keys')
    .values({
      id: newId(),
      user_id: input.userId,
      name: input.name,
      type: input.type,
      public_key: input.publicKey,
      fingerprint: input.fingerprint,
      created_at: input.now,
    })
    .onConflict((conflict) =>
      conflict.columns(['user_id', 'fingerprint']).where('removed_at', 'is', null).doNothing(),
    )
    .returningAll()
    .executeTakeFirst();
  return row && toSshKey(row);
}

/** Ends what was opened with it, too. Undefined when the person has no such key. */
export async function removeSshKey(
  db: Db,
  { userId, keyId, now }: { userId: string; keyId: string; now: Date },
): Promise<SshKey | undefined> {
  const row = await db
    .updateTable('user_ssh_keys')
    .set({ removed_at: now })
    .where('id', '=', keyId)
    .where('user_id', '=', userId)
    .where('removed_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
  if (!row) return undefined;
  await notifyRightsChange(db, null);
  return toSshKey(row);
}

/** Everybody who may log in with this key. Two people can have entered the same one. */
export async function findSshKeyOwners(
  db: Db,
  { fingerprint, publicKey }: { fingerprint: string; publicKey: string },
): Promise<{ keyId: string; userId: string }[]> {
  const rows = await db
    .selectFrom('user_ssh_keys as k')
    .innerJoin('users as u', 'u.id', 'k.user_id')
    .select(['k.id', 'k.user_id'])
    .where('k.fingerprint', '=', fingerprint)
    .where('k.public_key', '=', publicKey)
    .where('k.removed_at', 'is', null)
    .where('u.disabled_at', 'is', null)
    .orderBy('k.id')
    .execute();
  return rows.map(({ id, user_id }) => ({ keyId: id, userId: user_id }));
}

/** Whether a key still counts, for what was opened with it. */
export async function isSshKeyLive(db: Db, keyId: string): Promise<boolean> {
  const row = await db
    .selectFrom('user_ssh_keys as k')
    .innerJoin('users as u', 'u.id', 'k.user_id')
    .select('k.id')
    .where('k.id', '=', keyId)
    .where('k.removed_at', 'is', null)
    .where('u.disabled_at', 'is', null)
    .executeTakeFirst();
  return row !== undefined;
}

export async function touchSshKey(db: Db | Trx, { keyId, now }: { keyId: string; now: Date }): Promise<void> {
  await db.updateTable('user_ssh_keys').set({ last_used_at: now }).where('id', '=', keyId).execute();
}
