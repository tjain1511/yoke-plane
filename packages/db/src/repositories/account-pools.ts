import type { AccountPoolView, CoolingReason, HarnessKind } from '@yoke/contracts';
import {
  accountStatus,
  err,
  ok,
  type PoolCandidate,
  type PoolExhausted,
  type Result,
  restUntil,
  selectAccount,
} from '@yoke/domain';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { isoOrNull, newId } from '../values.ts';

export interface AccountPool {
  id: string;
  name: string;
  harness: HarnessKind;
  maxSessionsPerAccount: number;
  createdAt: Date;
}

interface Member extends PoolCandidate {
  poolId: string;
  label: string;
  coolingReason: CoolingReason | null;
}

/** Pools that were not removed, by name. */
export async function listAccountPools(
  trx: Trx,
  tenant: TenantScope,
  filter: { id?: string } = {},
): Promise<AccountPool[]> {
  let select = trx
    .selectFrom('harness_account_pools')
    .select(['id', 'name', 'harness', 'max_sessions_per_account as maxSessionsPerAccount'])
    .select('created_at as createdAt')
    .where('organization_id', '=', tenant.organizationId)
    .where('removed_at', 'is', null);
  if (filter.id !== undefined) select = select.where('id', '=', filter.id);
  return select.orderBy('name').execute();
}

async function listMembers(trx: Trx, tenant: TenantScope, poolIds: readonly string[]): Promise<Member[]> {
  if (poolIds.length === 0) return [];
  return trx
    .selectFrom('harness_account_pool_members as pm')
    .innerJoin('harness_accounts as a', 'a.id', 'pm.account_id')
    .select(['pm.pool_id as poolId', 'a.id', 'a.label', 'a.last_assigned_at as lastAssignedAt'])
    .select(['a.cooling_until as coolingUntil', 'a.cooling_reason as coolingReason'])
    .select((eb) => [
      eb('a.revoked_at', 'is not', null).$castTo<boolean>().as('revoked'),
      // All of its sessions, whichever pool or person chose it. The same count as for the quotas.
      eb
        .selectFrom('sessions as s')
        .select((sessions) => sessions.fn.countAll<number>().as('count'))
        .whereRef('s.harness_account_id', '=', 'a.id')
        .where((session) =>
          session.or([
            session.exists(
              session
                .selectFrom('session_vms as vm')
                .select('vm.id')
                .whereRef('vm.session_id', '=', 's.id')
                .where('vm.status', 'not in', ['destroyed', 'failed']),
            ),
            session.exists(
              session
                .selectFrom('turns as t')
                .select('t.id')
                .whereRef('t.session_id', '=', 's.id')
                .where('t.status', 'in', ['queued', 'dispatched', 'running', 'awaiting_approval']),
            ),
          ]),
        )
        .$asScalar()
        .$notNull()
        .as('activeSessions'),
    ])
    .where('pm.organization_id', '=', tenant.organizationId)
    .where('pm.pool_id', 'in', poolIds)
    .orderBy('a.id')
    .execute();
}

export async function describeAccountPools(
  trx: Trx,
  tenant: TenantScope,
  pools: readonly AccountPool[],
  now: Date,
): Promise<AccountPoolView[]> {
  const members = await listMembers(
    trx,
    tenant,
    pools.map(({ id }) => id),
  );
  return pools.map(({ createdAt, ...pool }) => ({
    ...pool,
    accounts: members
      .filter(({ poolId }) => poolId === pool.id)
      .map((member) => {
        const status = accountStatus(member, pool.maxSessionsPerAccount, now);
        return {
          id: member.id,
          label: member.label,
          status,
          activeSessions: member.activeSessions,
          coolingUntil: status === 'cooling' ? isoOrNull(member.coolingUntil) : null,
          coolingReason: status === 'cooling' ? member.coolingReason : null,
          lastAssignedAt: isoOrNull(member.lastAssignedAt),
        };
      }),
    createdAt: createdAt.toISOString(),
  }));
}

/** Refuses a name that another pool has. */
export async function createAccountPool(
  trx: Trx,
  ctx: TenantContext,
  input: { name: string; harness: HarnessKind; maxSessionsPerAccount: number; now: Date },
): Promise<Result<AccountPool, 'name_taken'>> {
  const row = await trx
    .insertInto('harness_account_pools')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      name: input.name,
      harness: input.harness,
      max_sessions_per_account: input.maxSessionsPerAccount,
      created_by: ctx.userId,
      created_at: input.now,
    })
    .onConflict((conflict) => conflict.doNothing())
    .returning(['id', 'name', 'harness', 'max_sessions_per_account as maxSessionsPerAccount'])
    .returning('created_at as createdAt')
    .executeTakeFirst();
  return row ? ok(row) : err('name_taken');
}

/** False when another pool has the name. */
export async function updateAccountPool(
  trx: Trx,
  tenant: TenantScope,
  poolId: string,
  patch: {
    name?: string | undefined;
    maxSessionsPerAccount?: number | undefined;
    removedAt?: Date | undefined;
  },
): Promise<boolean> {
  if (Object.values(patch).every((value) => value === undefined)) return true;
  if (patch.name !== undefined) {
    const other = await trx
      .selectFrom('harness_account_pools')
      .select('id')
      .where('organization_id', '=', tenant.organizationId)
      .where('name', '=', patch.name)
      .where('id', '<>', poolId)
      .where('removed_at', 'is', null)
      .executeTakeFirst();
    if (other) return false;
  }
  await trx
    .updateTable('harness_account_pools')
    .set({
      name: patch.name,
      max_sessions_per_account: patch.maxSessionsPerAccount,
      removed_at: patch.removedAt,
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', poolId)
    .execute();
  return true;
}

/** Gives a pool exactly these accounts. The caller checks what they are. */
export async function setPoolAccounts(
  trx: Trx,
  tenant: TenantScope,
  { pool, accountIds }: { pool: Pick<AccountPool, 'id' | 'harness'>; accountIds: readonly string[] },
): Promise<void> {
  await trx
    .deleteFrom('harness_account_pool_members')
    .where('organization_id', '=', tenant.organizationId)
    .where('pool_id', '=', pool.id)
    .execute();
  if (accountIds.length === 0) return;
  await trx
    .insertInto('harness_account_pool_members')
    .values(
      accountIds.map((accountId) => ({
        organization_id: tenant.organizationId,
        pool_id: pool.id,
        account_id: accountId,
        harness: pool.harness,
      })),
    )
    .execute();
}

/**
 * Takes the next account of a pool for a new session, or says why there is none. The accounts stay
 * locked until the transaction ends, so concurrent requests take turns and a rollback gives it back.
 */
export async function assignPoolAccount(
  trx: Trx,
  tenant: TenantScope,
  { pool, now }: { pool: AccountPool; now: Date },
): Promise<Result<string, PoolExhausted>> {
  await trx
    .selectFrom('harness_accounts')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', 'in', (eb) =>
      eb.selectFrom('harness_account_pool_members').select('account_id').where('pool_id', '=', pool.id),
    )
    .orderBy('id')
    .forNoKeyUpdate()
    .execute();
  // Read again: what the lock waited for may have changed all of it.
  const members = await listMembers(trx, tenant, [pool.id]);
  const chosen = selectAccount(members, pool.maxSessionsPerAccount, now);
  if (!chosen.ok) return chosen;
  // Later than every other one's, also for requests in the same millisecond. Otherwise they would tie.
  const latest = Math.max(...members.map(({ lastAssignedAt }) => lastAssignedAt?.getTime() ?? 0));
  await trx
    .updateTable('harness_accounts')
    .set({ last_assigned_at: new Date(Math.max(now.getTime(), latest + 1)) })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', chosen.value.id)
    .execute();
  return ok(chosen.value.id);
}

/**
 * Remembers what a finished turn says about the shared account its session uses. A failure makes the
 * account rest: until its limit resets if that is known, otherwise longer after each one in a row. Several
 * at once count as one, but one that knows of a later reset makes the rest longer. A turn that worked after
 * the rest starts the count again. Returns the account when it began to rest, or rests longer.
 */
export async function recordAccountUse(
  trx: Trx,
  tenant: TenantScope,
  {
    sessionId,
    failure,
    resetsAt = null,
    now,
  }: { sessionId: string; failure: CoolingReason | null; resetsAt?: Date | null; now: Date },
): Promise<{ accountId: string; coolingUntil: Date; failures: number } | null> {
  const account = await trx
    .selectFrom('sessions as s')
    .innerJoin('harness_accounts as a', 'a.id', 's.harness_account_id')
    .select(['a.id', 'a.consecutive_failures', 'a.cooling_until'])
    .where('s.organization_id', '=', tenant.organizationId)
    .where('s.id', '=', sessionId)
    .where('a.owner_user_id', 'is', null)
    .forNoKeyUpdate('a')
    .executeTakeFirst();
  if (!account) return null;
  const resting =
    account.cooling_until !== null && account.cooling_until > now ? account.cooling_until : null;
  if (!failure) {
    if (!resting && account.consecutive_failures > 0) await clearAccountCooling(trx, tenant, account.id);
    return null;
  }
  const failures = resting ? account.consecutive_failures : account.consecutive_failures + 1;
  const coolingUntil = restUntil({ reason: failure, failures, resetsAt, now });
  if (resting && (resetsAt === null || coolingUntil <= resting)) return null;
  await trx
    .updateTable('harness_accounts')
    .set({ consecutive_failures: failures, cooling_until: coolingUntil, cooling_reason: failure })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', account.id)
    .execute();
  return { accountId: account.id, coolingUntil, failures };
}

/** Puts an account back to work at once, for example because its key was replaced. */
export async function clearAccountCooling(trx: Trx, tenant: TenantScope, accountId: string): Promise<void> {
  await trx
    .updateTable('harness_accounts')
    .set({ consecutive_failures: 0, cooling_until: null, cooling_reason: null })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', accountId)
    .execute();
}
