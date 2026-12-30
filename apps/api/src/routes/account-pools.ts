import {
  type AccountPoolView,
  CreateAccountPool,
  type HarnessKind,
  Id,
  UpdateAccountPool,
} from '@yoke/contracts';
import {
  type AccountPool,
  createAccountPool,
  describeAccountPools,
  getHarnessAccount,
  listAccountPools,
  setPoolAccounts,
  updateAccountPool,
} from '@yoke/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { idempotent } from '../http/idempotency.ts';
import { requirePermission, type TenantCall, type TenantRoutes } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';

const PoolParams = z.object({ poolId: Id });
const NAME_TAKEN = 'a pool with this name already exists';

async function poolOf(call: TenantCall): Promise<AccountPool> {
  const { poolId } = parse(PoolParams, call.request.params);
  const [pool] = await listAccountPools(call.trx, call.ctx, { id: poolId });
  if (!pool) throw notFound('account pool');
  return pool;
}

async function viewOf({ trx, ctx, now }: TenantCall, poolId: string): Promise<AccountPoolView> {
  const pools = await listAccountPools(trx, ctx, { id: poolId });
  const [view] = await describeAccountPools(trx, ctx, pools, now);
  if (!view) throw notFound('account pool');
  return view;
}

/** Only shared accounts with a key: a subscription belongs to one person (ADR 0008). */
async function checkAccounts(
  { trx, ctx }: TenantCall,
  harness: HarnessKind,
  accountIds: readonly string[],
): Promise<void> {
  for (const accountId of accountIds) {
    const account = await getHarnessAccount(trx, ctx, accountId);
    // Somebody's personal account looks like none.
    if (account?.ownerUserId !== null || account.revokedAt) throw notFound('harness account');
    if (account.harness !== harness) {
      throw new ApiError('validation_failed', `"${account.label}" is for the ${account.harness} harness`);
    }
    if (account.mode !== 'api_key') {
      throw new ApiError('auth_mode_not_allowed', 'a pool can only have accounts with an API key');
    }
  }
}

const audit = (call: TenantCall, action: string, poolId: string, detail: Record<string, unknown>) =>
  appendUserAction(
    call.trx,
    { ...call.ctx, action: `account_pool.${action}`, target: { type: 'account_pool', id: poolId }, detail },
    call.now,
  );

/** Pools of the organization's harness accounts. */
export function registerAccountPoolRoutes(app: FastifyInstance, tenant: TenantRoutes): void {
  app.get(
    '/harness-account-pools',
    tenant(async (call) => {
      requirePermission(call, 'harness_account.use');
      const pools = await listAccountPools(call.trx, call.ctx);
      const items = await describeAccountPools(call.trx, call.ctx, pools, call.now);
      return { items, nextCursor: null };
    }),
  );

  app.get(
    '/harness-account-pools/:poolId',
    tenant(async (call) => {
      requirePermission(call, 'harness_account.use');
      return viewOf(call, (await poolOf(call)).id);
    }),
  );

  app.post(
    '/harness-account-pools',
    tenant(async (call) => {
      requirePermission(call, 'harness_account.manage');
      const { accountIds, ...input } = parse(CreateAccountPool, call.request.body);
      call.reply.code(201);
      return idempotent(call, { accountIds, ...input }, async () => {
        await checkAccounts(call, input.harness, accountIds);
        const pool = await createAccountPool(call.trx, call.ctx, { ...input, now: call.now });
        if (!pool.ok) throw new ApiError('conflict', NAME_TAKEN);
        await setPoolAccounts(call.trx, call.ctx, { pool: pool.value, accountIds });
        await audit(call, 'create', pool.value.id, { ...input, accountIds });
        return viewOf(call, pool.value.id);
      });
    }),
  );

  app.patch(
    '/harness-account-pools/:poolId',
    tenant(async (call) => {
      requirePermission(call, 'harness_account.manage');
      const pool = await poolOf(call);
      const { accountIds, ...patch } = parse(UpdateAccountPool, call.request.body);
      if (!(await updateAccountPool(call.trx, call.ctx, pool.id, patch))) {
        throw new ApiError('conflict', NAME_TAKEN);
      }
      if (accountIds) {
        // One that was revoked while it was a member may stay, so that clients can send the list back.
        const { accounts } = await viewOf(call, pool.id);
        const members = new Set(accounts.map(({ id }) => id));
        await checkAccounts(
          call,
          pool.harness,
          accountIds.filter((id) => !members.has(id)),
        );
        await setPoolAccounts(call.trx, call.ctx, { pool, accountIds });
      }
      await audit(call, 'update', pool.id, { ...patch, ...(accountIds && { accountIds }) });
      return viewOf(call, pool.id);
    }),
  );

  // Its sessions keep their accounts. Webhooks that use it are refused from now on.
  app.delete(
    '/harness-account-pools/:poolId',
    tenant(async (call) => {
      requirePermission(call, 'harness_account.manage');
      const pool = await poolOf(call);
      await updateAccountPool(call.trx, call.ctx, pool.id, { removedAt: call.now });
      await audit(call, 'remove', pool.id, {});
      call.reply.code(204);
      return undefined;
    }),
  );
}
