import type { HarnessKind } from '@yoke/contracts';
import type { TenantContext, Trx } from '../tenancy.ts';

/** A sign-in at a vendor that waits for its person, whose program runs in the sign-in service. */
export interface HarnessSignInRecord {
  id: string;
  harness: HarnessKind;
  /** The account that gets a new login, or the label of the account to make. */
  target: { accountId: string } | { label: string };
  expiresAt: Date;
}

/** Remembers a sign-in of the caller. Returns the ones it takes the place of, to end their programs. */
export async function createHarnessSignIn(
  trx: Trx,
  ctx: TenantContext,
  { id, harness, target, expiresAt }: HarnessSignInRecord,
): Promise<string[]> {
  const replaced = await trx
    .deleteFrom('harness_sign_ins')
    .where('organization_id', '=', ctx.organizationId)
    .where('user_id', '=', ctx.userId)
    .where('harness', '=', harness)
    .returning('id')
    .execute();
  await trx
    .insertInto('harness_sign_ins')
    .values({
      id,
      organization_id: ctx.organizationId,
      user_id: ctx.userId,
      harness,
      account_id: 'accountId' in target ? target.accountId : null,
      label: 'label' in target ? target.label : null,
      expires_at: expiresAt,
    })
    .execute();
  return replaced.map((row) => row.id);
}

/** Only the caller's own. */
export async function getHarnessSignIn(
  trx: Trx,
  ctx: TenantContext,
  id: string,
): Promise<HarnessSignInRecord | undefined> {
  const row = await trx
    .selectFrom('harness_sign_ins')
    .select(['id', 'harness', 'account_id', 'label', 'expires_at'])
    .where('organization_id', '=', ctx.organizationId)
    .where('user_id', '=', ctx.userId)
    .where('id', '=', id)
    .executeTakeFirst();
  return (
    row && {
      id: row.id,
      harness: row.harness,
      target: row.account_id === null ? { label: row.label ?? '' } : { accountId: row.account_id },
      expiresAt: row.expires_at,
    }
  );
}

/** Whether there was one of the caller. What it was for can then only be done once. */
export async function endHarnessSignIn(trx: Trx, ctx: TenantContext, id: string): Promise<boolean> {
  const { numDeletedRows } = await trx
    .deleteFrom('harness_sign_ins')
    .where('organization_id', '=', ctx.organizationId)
    .where('user_id', '=', ctx.userId)
    .where('id', '=', id)
    .executeTakeFirst();
  return numDeletedRows > 0n;
}
