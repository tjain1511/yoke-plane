import { RUNTIME_CONTROL_CHANNEL } from '@yoke/contracts';
import { sql } from 'kysely';
import type { Db } from '../client.ts';
import type { TenantScope, Trx } from '../tenancy.ts';
import { hashToken, newToken } from '../tokens.ts';
import { newId } from '../values.ts';

/** What a runtime connection is bound to. */
export interface RuntimeBinding extends TenantScope {
  sessionId: string;
  generation: number;
  machineId: string;
}

/** Makes a token valid. Only its hash is stored. */
export async function recordRuntimeToken(
  trx: Trx,
  tenant: TenantScope,
  input: { id: string; token: string; machineId: string; expiresAt: Date; replaces?: string },
): Promise<void> {
  await trx
    .insertInto('runtime_tokens')
    .values({
      id: input.id,
      organization_id: tenant.organizationId,
      session_vm_id: input.machineId,
      token_hash: hashToken(input.token),
      expires_at: input.expiresAt,
      replaces_id: input.replaces ?? null,
    })
    .execute();
}

/**
 * Returns the only copy of the raw token. `replaces` is the ID of the token it is given in exchange
 * for, which stays valid until this one is presented.
 */
export async function mintRuntimeToken(
  trx: Trx,
  tenant: TenantScope,
  input: { machineId: string; expiresAt: Date; replaces?: string },
): Promise<string> {
  const token = newToken();
  await recordRuntimeToken(trx, tenant, { ...input, id: newId(), token });
  return token;
}

/** A runtime that was started, or is about to be, and has not connected yet. */
export interface PendingRuntimeStart {
  /** Of its token. */
  id: string;
  tokenHash: string;
  /** Until when it may connect. */
  expiresAt: Date;
}

/**
 * The newest start of a runtime on this machine that may still connect for the first time. Undefined when none is on its way: each one has connected, or its token has expired. Hold the
 * session lock to act on the answer.
 */
export async function pendingRuntimeStart(
  trx: Trx,
  tenant: TenantScope,
  { machineId, now }: { machineId: string; now: Date },
): Promise<PendingRuntimeStart | undefined> {
  const row = await trx
    .selectFrom('runtime_tokens')
    .select(['id', 'token_hash', 'expires_at'])
    .where('organization_id', '=', tenant.organizationId)
    .where('session_vm_id', '=', machineId)
    // Tokens given to a connected runtime replace another one. Only a bootstrap brings a first one.
    .where('replaces_id', 'is', null)
    .where('used_at', 'is', null)
    .where('revoked_at', 'is', null)
    .where('expires_at', '>', now)
    .orderBy('expires_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row && { id: row.id, tokenHash: row.token_hash, expiresAt: row.expires_at };
}

/**
 * Exchanges a token for its binding and revokes the machine's older ones. The token itself works again
 * until its replacement is presented, because the runtime may never have received that. Undefined when
 * the token is unknown, revoked or expired, or its machine is being destroyed or gone. Cross-tenant,
 * because the token is what names the tenant.
 *
 * Call it first in the transaction that mints the replacement: it makes a machine's handshakes wait
 * for each other.
 */
export async function consumeRuntimeToken(
  db: Db,
  { token, now }: { token: string; now: Date },
): Promise<(RuntimeBinding & { tokenId: string }) | undefined> {
  const { rows } = await sql<RuntimeBinding & { tokenId: string }>`
    select organization_id as "organizationId", session_id as "sessionId", generation,
      machine_id as "machineId", token_id as "tokenId"
    from consume_runtime_token(${hashToken(token)}, ${now})`.execute(db);
  return rows[0];
}

/**
 * Like `notifyRuntimeControl`, for access that somebody waits for. It has a name of its own because it
 * says nothing about the machine being awake.
 */
export async function requestMachineAccess(trx: Trx, tenant: TenantScope, machineId: string): Promise<void> {
  const payload = `${tenant.organizationId}:${machineId}:access`;
  await sql`select pg_notify(${RUNTIME_CONTROL_CHANNEL}, ${payload})`.execute(trx);
}

/** The same for something that somebody asked of the repository on the machine. */
export async function requestRepositoryWork(trx: Trx, tenant: TenantScope, machineId: string): Promise<void> {
  const payload = `${tenant.organizationId}:${machineId}:repository`;
  await sql`select pg_notify(${RUNTIME_CONTROL_CHANNEL}, ${payload})`.execute(trx);
}

/** What the machine has of its session may have changed, or has to go before it sleeps. */
export async function requestEnvironment(trx: Trx, tenant: TenantScope, machineId: string): Promise<void> {
  const payload = `${tenant.organizationId}:${machineId}:environment`;
  await sql`select pg_notify(${RUNTIME_CONTROL_CHANNEL}, ${payload})`.execute(trx);
}

/** Tells the api instance that holds this machine's runtime to look for something to send. Sent on commit. */
export async function notifyRuntimeControl(trx: Trx, tenant: TenantScope, machineId: string): Promise<void> {
  await sql`select pg_notify(${RUNTIME_CONTROL_CHANNEL}, ${`${tenant.organizationId}:${machineId}`})`.execute(
    trx,
  );
}
