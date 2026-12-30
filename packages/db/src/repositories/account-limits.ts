import type { AccountLimits, LimitHit, LiveLimitsOutcome, PlanLimits } from '@yoke/contracts';
import { mergeLimits, replaceLimits } from '@yoke/domain';
import type { Updateable } from 'kysely';
import type { Database } from '../schema.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { toJson } from '../values.ts';

interface Observed {
  accountId: string;
  turnId: string;
  now: Date;
}

/** Takes in what a turn reported about the plan of its account. */
export async function recordAccountLimits(
  trx: Trx,
  tenant: TenantScope,
  { accountId, turnId, now, limits }: Observed & { limits: PlanLimits },
): Promise<void> {
  const before = await lockLimits(trx, tenant, accountId);
  const { plan, windows } = mergeLimits(before, limits, now);
  await updateLimits(trx, tenant, accountId, {
    ...{ plan, windows: toJson(windows), observed_at: now, observed_turn_id: turnId },
  });
}

/** Why asking a vendor gave no numbers. */
export type LimitsFailure = Extract<LiveLimitsOutcome, 'login_refused' | 'unavailable'>;

/**
 * Takes the turn to ask the vendor, which only one gets in `everyMs`. Everybody else gets what came of it.
 * Until that is recorded it counts as `unavailable`, so nothing waits for a process that is gone.
 */
export async function claimLimitsRead(
  trx: Trx,
  tenant: TenantScope,
  { accountId, now, everyMs }: { accountId: string; now: Date; everyMs: number },
): Promise<{ claimed: true } | { claimed: false; failure: LimitsFailure | null }> {
  const { asked_at: askedAt, ask_failure: failure } = await lockLimits(trx, tenant, accountId);
  if (askedAt && now.getTime() - askedAt.getTime() < everyMs) return { claimed: false, failure };
  await updateLimits(trx, tenant, accountId, { asked_at: now, ask_failure: 'unavailable' });
  return { claimed: true };
}

/** Records what the vendor answered. */
export async function recordLiveLimits(
  trx: Trx,
  tenant: TenantScope,
  { accountId, now, limits }: { accountId: string; now: Date; limits: PlanLimits },
): Promise<void> {
  const { plan, windows } = replaceLimits(await lockLimits(trx, tenant, accountId), limits, now);
  await updateLimits(trx, tenant, accountId, {
    ...{ plan, windows: toJson(windows), observed_at: now, observed_turn_id: null, ask_failure: null },
  });
}

export const recordLimitsFailure = (
  trx: Trx,
  tenant: TenantScope,
  { accountId, failure }: { accountId: string; failure: LimitsFailure },
): Promise<void> => updateLimits(trx, tenant, accountId, { ask_failure: failure });

/** Lets the vendor be asked at once, because the login is another one now. */
export const forgetLimitsRead = (trx: Trx, tenant: TenantScope, accountId: string): Promise<void> =>
  updateLimits(trx, tenant, accountId, { asked_at: null, ask_failure: null });

/** Creates the row first, so that two reports for one account wait for each other instead of losing a window. */
async function lockLimits(trx: Trx, tenant: TenantScope, accountId: string) {
  await trx
    .insertInto('harness_account_limits')
    .values({ account_id: accountId, organization_id: tenant.organizationId, windows: '[]', hit: null })
    .onConflict((conflict) => conflict.column('account_id').doNothing())
    .execute();
  return trx
    .selectFrom('harness_account_limits')
    .select(['plan', 'windows', 'asked_at', 'ask_failure'])
    .where('organization_id', '=', tenant.organizationId)
    .where('account_id', '=', accountId)
    .forUpdate()
    .executeTakeFirstOrThrow();
}

async function updateLimits(
  trx: Trx,
  tenant: TenantScope,
  accountId: string,
  change: Updateable<Database['harness_account_limits']>,
): Promise<void> {
  await trx
    .updateTable('harness_account_limits')
    .set(change)
    .where('organization_id', '=', tenant.organizationId)
    .where('account_id', '=', accountId)
    .execute();
}

/** Records that a limit of the account ended a turn. */
export async function recordLimitHit(
  trx: Trx,
  tenant: TenantScope,
  { accountId, turnId, now, limit }: Observed & { limit: LimitHit },
): Promise<void> {
  const hit = { hit_at: now, hit_turn_id: turnId, hit: toJson(limit) };
  await trx
    .insertInto('harness_account_limits')
    .values({ account_id: accountId, organization_id: tenant.organizationId, windows: '[]', ...hit })
    .onConflict((conflict) => conflict.column('account_id').doUpdateSet(hit))
    .execute();
}

/**
 * The active subscriptions of the organization, also those that nothing is known about. Without
 * `everybody` only the ones the user may use.
 */
export async function listAccountLimits(
  trx: Trx,
  ctx: TenantContext,
  { everybody }: { everybody: boolean },
): Promise<Omit<AccountLimits, 'counted'>[]> {
  let query = trx
    .selectFrom('harness_accounts as a')
    .leftJoin('harness_account_limits as l', 'l.account_id', 'a.id')
    .leftJoin('users as u', 'u.id', 'a.owner_user_id')
    .select([
      'a.id',
      'a.harness',
      'a.label',
      'u.id as ownerId',
      'u.email',
      'u.display_name as displayName',
      'l.plan',
      'l.windows',
      'l.observed_at as observedAt',
      'l.observed_turn_id as observedTurnId',
      'l.hit_at as hitAt',
      'l.hit_turn_id as hitTurnId',
      'l.hit',
    ])
    .where('a.organization_id', '=', ctx.organizationId)
    .where('a.mode', '=', 'subscription_stored')
    .where('a.revoked_at', 'is', null);
  if (!everybody) {
    query = query.where((eb) =>
      eb.or([eb('a.owner_user_id', 'is', null), eb('a.owner_user_id', '=', ctx.userId)]),
    );
  }
  const rows = await query
    .orderBy('a.owner_user_id', (order) => order.asc().nullsLast())
    .orderBy('a.id')
    .execute();
  return rows.map((row) => ({
    account: {
      id: row.id,
      harness: row.harness,
      label: row.label,
      scope: row.ownerId === null ? 'organization' : 'personal',
    },
    owner:
      row.ownerId === null
        ? null
        : { id: row.ownerId, email: row.email ?? '', displayName: row.displayName ?? '' },
    plan: row.plan,
    windows: row.windows ?? [],
    observedAt: row.observedAt?.toISOString() ?? null,
    source: row.observedAt && (row.observedTurnId === null ? 'live' : 'turn'),
    lastHit:
      row.hit && row.hitAt && row.hitTurnId
        ? { ...row.hit, at: row.hitAt.toISOString(), turnId: row.hitTurnId }
        : null,
  }));
}
