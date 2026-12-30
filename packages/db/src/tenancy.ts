import type { Role } from '@yoke/contracts';
import { sql, type Transaction } from 'kysely';
import type { Db } from './client.ts';
import type { Database } from './schema.ts';

/** What reading or writing tenant data needs. Loops and jobs, which act for no user, have only this. */
export interface TenantScope {
  organizationId: string;
}

/** A user acting in one organization, with the role read for this request. */
export interface TenantContext extends TenantScope {
  userId: string;
  role: Role;
}

export type Trx = Transaction<Database>;

/**
 * Runs `fn` in a transaction that sees only this organization's rows. Repositories also filter by
 * organization; this makes a missed filter return nothing. An error rolls everything back.
 */
export function withTenant<T>(db: Db, tenant: TenantScope, fn: (trx: Trx) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (trx) => {
    await setTenant(trx, tenant);
    return fn(trx);
  });
}

/** `withTenant` for reads that must all see the same moment, whatever commits meanwhile. */
export function withTenantSnapshot<T>(db: Db, tenant: TenantScope, fn: (trx: Trx) => Promise<T>): Promise<T> {
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (trx) => {
      await setTenant(trx, tenant);
      return fn(trx);
    });
}

/** Lasts until the transaction ends. */
export async function setTenant(trx: Trx, { organizationId }: TenantScope): Promise<void> {
  await sql`select set_config('app.organization_id', ${organizationId}::uuid::text, true)`.execute(trx);
}
