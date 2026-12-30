import { sql } from 'kysely';
import type { Db } from '../client.ts';
import { hashToken, newToken } from '../tokens.ts';
import { newId } from '../values.ts';
import type { User } from './identity.ts';
import { notifyRightsChange } from './rights-changes.ts';

export interface WebSession {
  id: string;
  user: User;
  activeOrganizationId: string | null;
  expiresAt: Date;
}

/** Returns the only copy of the raw token. */
export async function createWebSession(
  db: Db,
  input: { userId: string; activeOrganizationId: string | null; expiresAt: Date },
): Promise<{ id: string; token: string }> {
  const id = newId();
  const token = newToken();
  await db
    .insertInto('web_sessions')
    .values({
      id,
      user_id: input.userId,
      token_hash: hashToken(token),
      active_organization_id: input.activeOrganizationId,
      expires_at: input.expiresAt,
    })
    .execute();
  return { id, token };
}

/** Undefined when the token is unknown, expired or revoked, or its user is disabled. */
export async function findWebSession(
  db: Db,
  { token, now }: { token: string; now: Date },
): Promise<WebSession | undefined> {
  const row = await db
    .selectFrom('web_sessions as s')
    .innerJoin('users as u', 'u.id', 's.user_id')
    .select(['s.id', 's.active_organization_id', 's.expires_at', 's.user_id', 'u.email', 'u.display_name'])
    .where('s.token_hash', '=', hashToken(token))
    .where('s.expires_at', '>', now)
    .where('s.revoked_at', 'is', null)
    .where('u.disabled_at', 'is', null)
    .executeTakeFirst();
  return (
    row && {
      id: row.id,
      user: { id: row.user_id, email: row.email, displayName: row.display_name },
      activeOrganizationId: row.active_organization_id,
      expiresAt: row.expires_at,
    }
  );
}

/** Whether a sign-in still counts, for what was opened in it and has no cookie of it. */
export async function isWebSessionLive(
  db: Db,
  { webSessionId, now }: { webSessionId: string; now: Date },
): Promise<boolean> {
  const row = await db
    .selectFrom('web_sessions as s')
    .innerJoin('users as u', 'u.id', 's.user_id')
    .select('s.id')
    .where('s.id', '=', webSessionId)
    .where('s.expires_at', '>', now)
    .where('s.revoked_at', 'is', null)
    .where('u.disabled_at', 'is', null)
    .executeTakeFirst();
  return row !== undefined;
}

/** Returns false, and changes nothing, unless the session's user belongs to the organization. */
export async function setActiveOrganization(
  db: Db,
  { webSessionId, organizationId }: { webSessionId: string; organizationId: string },
): Promise<boolean> {
  const result = await db
    .updateTable('web_sessions')
    .set({ active_organization_id: organizationId })
    .where('id', '=', webSessionId)
    .where('revoked_at', 'is', null)
    .where(
      sql<boolean>`exists (select from user_organizations(web_sessions.user_id) o where o.id = ${organizationId})`,
    )
    .executeTakeFirst();
  return result.numUpdatedRows > 0n;
}

export async function revokeWebSession(
  db: Db,
  { webSessionId, now }: { webSessionId: string; now: Date },
): Promise<void> {
  await db
    .updateTable('web_sessions')
    .set({ revoked_at: now })
    .where('id', '=', webSessionId)
    .where('revoked_at', 'is', null)
    .execute();
  await notifyRightsChange(db, null);
}
