import { sql } from 'kysely';
import type { Db } from '../client.ts';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId } from '../values.ts';

/** What a credential was made for, and ends with. */
export type LeaseHolder = { turnId: string } | { machineId: string };

/** Remembers a credential that a source made, so that somebody ends it with the turn or the machine that has it. */
export async function createSecretLease(
  trx: Trx,
  { organizationId }: TenantScope,
  lease: {
    sourceId: string;
    sessionId: string;
    holder: LeaseHolder;
    /** What it takes to end the credential. */
    secretId: string;
    expiresAt: Date | null;
    now: Date;
  },
): Promise<void> {
  await trx
    .insertInto('secret_leases')
    .values({
      id: newId(),
      organization_id: organizationId,
      source_id: lease.sourceId,
      session_id: lease.sessionId,
      turn_id: 'turnId' in lease.holder ? lease.holder.turnId : null,
      machine_id: 'machineId' in lease.holder ? lease.holder.machineId : null,
      secret_id: lease.secretId,
      expires_at: lease.expiresAt,
      created_at: lease.now,
      next_attempt_at: lease.now,
    })
    .execute();
}

/** The machine does not get these sources any more, so what they made for it can end. */
export async function releaseMachineLeases(
  trx: Trx,
  tenant: TenantScope,
  { machineId, keepSourceIds, now }: { machineId: string; keepSourceIds: readonly string[]; now: Date },
): Promise<void> {
  await trx
    .updateTable('secret_leases')
    .set({ released_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('machine_id', '=', machineId)
    .where('ended_at', 'is', null)
    .where('released_at', 'is', null)
    .$if(keepSourceIds.length > 0, (query) => query.where('source_id', 'not in', keepSourceIds))
    .execute();
}

export interface SecretLeaseRef {
  id: string;
  organizationId: string;
}

/**
 * Cross-tenant: leases whose turn or machine is over, whose source was turned off or that ended by themselves. Nobody
 * else gets them before `retryAt`.
 */
export async function claimSecretLeases(
  db: Db,
  { now, retryAt, limit }: { now: Date; retryAt: Date; limit: number },
): Promise<SecretLeaseRef[]> {
  const { rows } = await sql<{ id: string; organization_id: string }>`
    select * from claim_secret_leases(${now}, ${retryAt}, ${limit})`.execute(db);
  return rows.map(({ id, organization_id }) => ({ id, organizationId: organization_id }));
}

export interface SecretLease {
  sourceId: string;
  sessionId: string;
  turnId: string | null;
  machineId: string | null;
  secretId: string;
  expiresAt: Date | null;
  /** How often somebody tried to end it, this time included. */
  attempts: number;
}

/** Undefined once it ended. */
export async function getOpenSecretLease(
  trx: Trx,
  tenant: TenantScope,
  id: string,
): Promise<SecretLease | undefined> {
  return trx
    .selectFrom('secret_leases')
    .select([
      'source_id as sourceId',
      'session_id as sessionId',
      'turn_id as turnId',
      'machine_id as machineId',
      'secret_id as secretId',
      'expires_at as expiresAt',
      'attempts',
    ])
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .where('ended_at', 'is', null)
    .executeTakeFirst();
}

/** False when somebody else ended it first. Revoke its secret in the same transaction. */
export async function endSecretLease(
  trx: Trx,
  tenant: TenantScope,
  { id, outcome, now }: { id: string; outcome: 'revoked' | 'expired' | 'failed'; now: Date },
): Promise<boolean> {
  const row = await trx
    .updateTable('secret_leases')
    .set({ ended_at: now, outcome })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .where('ended_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}
