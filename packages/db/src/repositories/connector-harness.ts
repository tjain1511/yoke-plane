import type { HarnessKind } from '@yoke/contracts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';

/** Whose sign-in, to which connector, for the sessions of which harness (ADR 0053). */
export interface HarnessSignInKey {
  connectorId: string;
  userId: string;
  harness: HarnessKind;
}

export interface ConnectorHarnessSignIn extends HarnessSignInKey {
  secretId: string;
  /** Goes up with every sign-in and renewal. */
  version: number;
  signedInAt: Date;
  expiresAt: Date | null;
  renewedAt: Date | null;
  /** Somebody renews it until then. */
  renewingUntil: Date | null;
  /** The server ended it. */
  endedAt: Date | null;
}

const COLUMNS = [
  'connector_id as connectorId',
  'user_id as userId',
  'harness',
  'secret_id as secretId',
  'version',
  'signed_in_at as signedInAt',
  'expires_at as expiresAt',
  'renewed_at as renewedAt',
  'renewing_until as renewingUntil',
  'ended_at as endedAt',
] as const;

export const getConnectorHarnessSignIn = (
  trx: Trx,
  tenant: TenantScope,
  { connectorId, userId, harness }: HarnessSignInKey,
  /** Until the transaction ends. */
  { lock = false }: { lock?: boolean } = {},
): Promise<ConnectorHarnessSignIn | undefined> =>
  trx
    .selectFrom('connector_harness_sign_ins')
    .select(COLUMNS)
    .where('organization_id', '=', tenant.organizationId)
    .where('connector_id', '=', connectorId)
    .where('user_id', '=', userId)
    .where('harness', '=', harness)
    .$if(lock, (query) => query.forUpdate())
    .executeTakeFirst();

/**
 * Puts a new sign-in in the place of the one before it, whatever renews that one meanwhile. Returns the
 * secret of the one before, to revoke in the same transaction. Hold the connector's lock.
 */
export async function putConnectorHarnessSignIn(
  trx: Trx,
  tenant: TenantScope,
  input: HarnessSignInKey & { secretId: string; expiresAt: Date | null; now: Date },
): Promise<string | undefined> {
  const before = await getConnectorHarnessSignIn(trx, tenant, input, { lock: true });
  const value = {
    secret_id: input.secretId,
    version: (before?.version ?? 0) + 1,
    signed_in_at: input.now,
    expires_at: input.expiresAt,
    renewed_at: null,
    renewing_until: null,
    ended_at: null,
  };
  await trx
    .insertInto('connector_harness_sign_ins')
    .values({
      organization_id: tenant.organizationId,
      connector_id: input.connectorId,
      user_id: input.userId,
      harness: input.harness,
      ...value,
    })
    .onConflict((conflict) => conflict.columns(['connector_id', 'user_id', 'harness']).doUpdateSet(value))
    .execute();
  return before?.secretId;
}

/** Changes it if it is still at `version`. False: somebody signed in again, or ended it. */
export async function updateConnectorHarnessSignIn(
  trx: Trx,
  tenant: TenantScope,
  { connectorId, userId, harness, version }: HarnessSignInKey & { version: number },
  change:
    | { renewingUntil: Date | null }
    /** The new value is in the secret already. */
    | { renewedAt: Date; expiresAt: Date | null }
    | { endedAt: Date },
): Promise<boolean> {
  const set =
    'renewingUntil' in change
      ? { renewing_until: change.renewingUntil }
      : 'endedAt' in change
        ? { ended_at: change.endedAt, renewing_until: null }
        : {
            version: version + 1,
            renewed_at: change.renewedAt,
            expires_at: change.expiresAt,
            renewing_until: null,
          };
  const { numUpdatedRows } = await trx
    .updateTable('connector_harness_sign_ins')
    .set(set)
    .where('organization_id', '=', tenant.organizationId)
    .where('connector_id', '=', connectorId)
    .where('user_id', '=', userId)
    .where('harness', '=', harness)
    .where('version', '=', version)
    .executeTakeFirst();
  return numUpdatedRows > 0n;
}

/**
 * Ends sign-ins here: those of a connector, those of a person, or one. Also what waits for a person. Returns
 * the secrets to revoke in the same transaction.
 */
export async function removeConnectorHarnessSignIns(
  trx: Trx,
  tenant: TenantScope,
  { connectorId, userId, harness }: Partial<HarnessSignInKey>,
): Promise<string[]> {
  const remove = (table: 'connector_harness_sign_ins' | 'connector_harness_sign_in_starts') =>
    trx
      .deleteFrom(table)
      .where('organization_id', '=', tenant.organizationId)
      .$if(connectorId !== undefined, (query) => query.where('connector_id', '=', connectorId ?? ''))
      .$if(userId !== undefined, (query) => query.where('user_id', '=', userId ?? ''))
      .$if(harness !== undefined, (query) => query.where('harness', '=', harness ?? 'fake'));
  await remove('connector_harness_sign_in_starts').execute();
  const rows = await remove('connector_harness_sign_ins').returning('secret_id').execute();
  return rows.map(({ secret_id }) => secret_id);
}

// ---------------------------------------------------------------- Sign-ins that wait for their person

export interface ConnectorHarnessSignInStart {
  id: string;
  connectorId: string;
  harness: HarnessKind;
  expiresAt: Date;
}

/** Remembers one of the caller. Returns the ones it takes the place of, to end their programs. */
export async function createConnectorHarnessSignInStart(
  trx: Trx,
  ctx: TenantContext,
  { id, connectorId, harness, expiresAt }: ConnectorHarnessSignInStart,
): Promise<string[]> {
  const replaced = await trx
    .deleteFrom('connector_harness_sign_in_starts')
    .where('organization_id', '=', ctx.organizationId)
    .where('connector_id', '=', connectorId)
    .where('user_id', '=', ctx.userId)
    .where('harness', '=', harness)
    .returning('id')
    .execute();
  await trx
    .insertInto('connector_harness_sign_in_starts')
    .values({
      id,
      organization_id: ctx.organizationId,
      connector_id: connectorId,
      user_id: ctx.userId,
      harness,
      expires_at: expiresAt,
    })
    .execute();
  return replaced.map((row) => row.id);
}

/** Only the caller's own. */
export const getConnectorHarnessSignInStart = (
  trx: Trx,
  ctx: TenantContext,
  id: string,
): Promise<ConnectorHarnessSignInStart | undefined> =>
  trx
    .selectFrom('connector_harness_sign_in_starts')
    .select(['id', 'connector_id as connectorId', 'harness', 'expires_at as expiresAt'])
    .where('organization_id', '=', ctx.organizationId)
    .where('user_id', '=', ctx.userId)
    .where('id', '=', id)
    .executeTakeFirst();

/** Whether there was one of the caller. What comes of it can then only be stored once. */
export async function endConnectorHarnessSignInStart(
  trx: Trx,
  ctx: TenantContext,
  id: string,
): Promise<boolean> {
  const { numDeletedRows } = await trx
    .deleteFrom('connector_harness_sign_in_starts')
    .where('organization_id', '=', ctx.organizationId)
    .where('user_id', '=', ctx.userId)
    .where('id', '=', id)
    .executeTakeFirst();
  return numDeletedRows > 0n;
}
