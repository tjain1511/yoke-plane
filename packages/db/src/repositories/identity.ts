import type { Me, Organization, Role } from '@yoke/contracts';
import { err, ok, type Result } from '@yoke/domain';
import { sql } from 'kysely';
import type { Db } from '../client.ts';
import { newId } from '../values.ts';

export type User = Me['user'];

export interface OidcIdentity {
  issuer: string;
  subject: string;
  email: string;
  displayName: string;
  /** The provider says so itself. Without that, the address proves nothing. */
  emailVerified?: boolean;
}

/**
 * Finds the user who signs in with this identity, or creates both. Global: no tenant needed.
 *
 * `email_taken` means another identity already owns the address. The two are not linked
 * automatically, because then any provider that asserts an address could take over its account.
 */
export function findOrCreateUser(
  db: Db,
  identity: OidcIdentity,
): Promise<Result<User, 'email_taken' | 'user_disabled'>> {
  return db.transaction().execute(async (trx) => {
    const find = () =>
      trx
        .selectFrom('identities')
        .innerJoin('users', 'users.id', 'identities.user_id')
        .select(['users.id', 'users.email', 'users.display_name', 'users.disabled_at'])
        .where('identities.issuer', '=', identity.issuer)
        .where('identities.subject', '=', identity.subject)
        .executeTakeFirst();

    let row = await find();
    if (!row) {
      const id = newId();
      const created = await trx
        .insertInto('users')
        .values({ id, email: identity.email, display_name: identity.displayName })
        .onConflict((conflict) => conflict.column('email').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (created) {
        await trx
          .insertInto('identities')
          .values({ id: newId(), user_id: id, issuer: identity.issuer, subject: identity.subject })
          .execute();
      }
      // Without `created`, a concurrent first sign-in of the same identity may have just committed.
      row = await find();
      if (!row) return err('email_taken');
    }
    if (row.disabled_at) return err('user_disabled');
    return ok({ id: row.id, email: row.email, displayName: row.display_name });
  });
}

/** The user's organizations with their current role in each. Empty for a disabled user. */
export async function listUserOrganizations(db: Db, userId: string): Promise<Organization[]> {
  const { rows } = await sql<Organization>`select * from user_organizations(${userId})`.execute(db);
  return rows;
}

/** The user's current role in one organization. Read it on every request. */
export async function getMembershipRole(
  db: Db,
  key: { userId: string; organizationId: string },
): Promise<Role | undefined> {
  const organizations = await listUserOrganizations(db, key.userId);
  return organizations.find(({ id }) => id === key.organizationId)?.role;
}
