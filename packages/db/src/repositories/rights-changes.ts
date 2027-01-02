import { sql } from 'kysely';
import type { Db } from '../client.ts';
import type { TenantScope, Trx } from '../tenancy.ts';

/**
 * NOTIFY channel that says "somebody may have lost a right": a role, a membership, a token, a sign-in,
 * a connection or a setting changed. Whoever holds a connection open checks again. Payload: the organization's ID,
 * or nothing when it concerns more than one.
 */
export const RIGHTS_CHANGES_CHANNEL = 'rights_changes';

export async function notifyRightsChange(db: Db | Trx, tenant: TenantScope | null): Promise<void> {
  await sql`select pg_notify(${RIGHTS_CHANGES_CHANNEL}, ${tenant?.organizationId ?? ''})`.execute(db);
}
