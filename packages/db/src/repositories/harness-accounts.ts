import type { CoolingReason, HarnessAccountMode, HarnessKind } from '@yoke/contracts';
import { err, ok, type Result } from '@yoke/domain';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { newId } from '../values.ts';
import type { CredentialInfo } from './provider-profiles.ts';

/** A login for one harness. Its credential is the secret `secretId`. */
export interface HarnessAccount {
  id: string;
  /** Null when everybody in the organization may use it. */
  ownerUserId: string | null;
  harness: HarnessKind;
  mode: HarnessAccountMode;
  label: string;
  secretId: string;
  createdAt: Date;
  revokedAt: Date | null;
  /** Until when and why it rests. In the past once it is over. */
  coolingUntil: Date | null;
  coolingReason: CoolingReason | null;
  credential: CredentialInfo;
}

async function select(
  trx: Trx,
  tenant: TenantScope,
  filter: { id: string } | { usableBy: string },
): Promise<HarnessAccount[]> {
  let query = trx
    .selectFrom('harness_accounts as a')
    .innerJoin('secrets as s', 's.id', 'a.secret_id')
    .select([
      'a.id',
      'a.owner_user_id as ownerUserId',
      'a.harness',
      'a.mode',
      'a.label',
      'a.secret_id as secretId',
      'a.created_at as createdAt',
      'a.revoked_at as revokedAt',
      'a.cooling_until as coolingUntil',
      'a.cooling_reason as coolingReason',
      's.version',
      's.fingerprint',
      's.created_at as storedAt',
      's.rotated_at as rotatedAt',
      's.last_used_at as lastUsedAt',
    ])
    .where('a.organization_id', '=', tenant.organizationId);
  if ('id' in filter) {
    query = query.where('a.id', '=', filter.id);
  } else {
    query = query
      .where('a.revoked_at', 'is', null)
      .where((eb) => eb.or([eb('a.owner_user_id', 'is', null), eb('a.owner_user_id', '=', filter.usableBy)]));
  }
  const rows = await query
    .orderBy('a.owner_user_id', (order) => order.asc().nullsLast())
    .orderBy('a.id')
    .execute();
  return rows.map(({ version, fingerprint, storedAt, rotatedAt, lastUsedAt, ...account }) => ({
    ...account,
    credential: { version, fingerprint, createdAt: storedAt, rotatedAt, lastUsedAt },
  }));
}

/** The active accounts a user may use: first their own, then the organization's, oldest first. */
export const listHarnessAccounts = (trx: Trx, ctx: TenantContext): Promise<HarnessAccount[]> =>
  select(trx, ctx, { usableBy: ctx.userId });

/** Any account of the organization, revoked ones included. Check the owner before using it. */
export const getHarnessAccount = async (
  trx: Trx,
  tenant: TenantScope,
  accountId: string,
): Promise<HarnessAccount | undefined> => (await select(trx, tenant, { id: accountId }))[0];

/** Refuses a label that the same owner already uses for this harness. */
export async function createHarnessAccount(
  trx: Trx,
  ctx: TenantContext,
  input: Pick<HarnessAccount, 'ownerUserId' | 'harness' | 'mode' | 'label' | 'secretId'> & { now: Date },
): Promise<Result<{ id: string }, 'label_taken'>> {
  const row = await trx
    .insertInto('harness_accounts')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      owner_user_id: input.ownerUserId,
      harness: input.harness,
      mode: input.mode,
      label: input.label,
      secret_id: input.secretId,
      created_by: ctx.userId,
      created_at: input.now,
    })
    .onConflict((conflict) => conflict.doNothing())
    .returning('id')
    .executeTakeFirst();
  return row ? ok(row) : err('label_taken');
}

/** Ends an account. Revoke its secret in the same transaction. Idempotent. */
export async function revokeHarnessAccount(
  trx: Trx,
  tenant: TenantScope,
  { accountId, now }: { accountId: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('harness_accounts')
    .set({ revoked_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', accountId)
    .where('revoked_at', 'is', null)
    .execute();
}
