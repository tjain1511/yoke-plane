import {
  AccountLimitsQuery,
  CreateHarnessAccount,
  type HarnessAccountView,
  type HarnessView,
  Id,
  RotateHarnessAccount,
} from '@yoke/contracts';
import {
  clearAccountCooling,
  createHarnessAccount,
  forgetLimitsRead,
  getHarnessAccount,
  type HarnessAccount,
  listHarnessAccounts,
  revokeHarnessAccount,
} from '@yoke/db';
import { allows } from '@yoke/domain';
import { credentialProblem, getHarnessAdapter, registeredHarnessKinds } from '@yoke/harness-adapters';
import type { SecretStore } from '@yoke/secrets';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import { credentialView } from '../credential-view.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { listUsableAccounts, modeProblem, requiresAccount } from '../harness-accounts.ts';
import { ApiError, notFound } from '../http/errors.ts';
import {
  requirePermission,
  requireWholeOrganization,
  runInTenant,
  stayMember,
  type TenantCall,
  type TenantRoutes,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { LiveLimits } from '../live-limits.ts';
import { loadSettings, offersHarness, requireOffered, withLoginSettings } from '../settings.ts';
import { canSignIn } from '../sign-in-service.ts';
import { accountLimits } from '../token-report.ts';

const AccountParams = z.object({ accountId: Id });

/**
 * Harnesses, and the logins stored for them. Like provider profiles, these routes take no
 * `Idempotency-Key`: its record would hold a hash of the credential.
 */
export function registerHarnessAccountRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  deps: Pick<ApiDependencies, 'config' | 'db' | 'clock' | 'secrets' | 'vendorFetch'>,
): void {
  const { config, secrets } = deps;
  const live = new LiveLimits(deps);
  app.get(
    '/harnesses',
    tenant(async (call) => {
      requirePermission(call, 'project.read');
      const settings = await loadSettings(call.trx, call.ctx, config);
      const allowed = withLoginSettings(config, settings);
      const usable = allows(call.ctx, 'harness_account.use')
        ? await listUsableAccounts(call.trx, call.ctx, allowed)
        : [];
      const offered = registeredHarnessKinds().filter((kind) => offersHarness(config, kind));
      const items = offered.map((kind): HarnessView => {
        const { liveApproval, authModes } = getHarnessAdapter(kind).capabilities();
        return {
          kind,
          enabled: settings['harness.enabled'].value.includes(kind),
          requiresAccount: requiresAccount(config, kind),
          signIn: canSignIn(config, kind),
          liveApproval,
          authModes: authModes.map((mode) => {
            const reason =
              mode === 'subscription_in_session'
                ? 'signing in inside a session is not supported yet'
                : modeProblem(allowed, mode);
            return { mode, enabled: reason === null, reason };
          }),
          accounts: usable
            .filter(({ harness }) => harness === kind)
            .map(({ id, label, mode, ownerUserId }) => ({ id, label, mode, scope: scopeOf(ownerUserId) })),
        };
      });
      return { items, nextCursor: null };
    }),
  );

  app.get(
    '/harness-accounts',
    tenant(async (call) => {
      requirePermission(call, 'harness_account.use');
      const accounts = await listHarnessAccounts(call.trx, call.ctx);
      return { items: accounts.map((account) => viewOf(account, call.now)), nextCursor: null };
    }),
  );

  app.get(
    '/harness-accounts/limits',
    tenant(async (call) => {
      const { owner } = parse(AccountLimitsQuery, call.request.query);
      requirePermission(call, 'harness_account.use');
      if (owner === 'all') {
        requirePermission(call, 'usage.read');
        requireWholeOrganization(call);
      }
      const items = await accountLimits(call.trx, call.ctx, { everybody: owner === 'all', now: call.now });
      return { items, nextCursor: null };
    }),
  );

  // A POST, because it uses the login. Safe to repeat: the vendor is asked at most once a minute.
  app.post('/harness-accounts/:accountId/limits/refresh', async (request, reply) => {
    const { accountId } = parse(AccountParams, request.params);
    const { ctx, account, not } = await runInTenant(deps, request, reply, async (call) => ({
      ctx: call.ctx,
      ...(await live.check(call, accountId)),
    }));
    const outcome = not ?? (await live.ask(ctx, account, request.log));
    return runInTenant(deps, request, reply, (call) => live.view(call, accountId, outcome));
  });

  app.post(
    '/harness-accounts',
    tenant(async (call) => {
      const { trx, ctx } = call;
      requirePermission(call, 'harness_account.manage_own');
      const input = parse(CreateHarnessAccount, call.request.body);
      requireOffered(config, input.harness);
      await stayMember(call);
      const { mode, scope, credential } = input;
      if (scope === 'organization') requirePermission(call, 'harness_account.manage');
      const settings = await loadSettings(trx, ctx, config);
      const refused = modeProblem(withLoginSettings(config, settings), mode);
      if (refused !== null) throw new ApiError('auth_mode_not_allowed', refused);
      if (scope === 'organization' && mode === 'subscription_stored') {
        throw new ApiError(
          'auth_mode_not_allowed',
          'a subscription belongs to one person and cannot be shared; add it as a personal account',
        );
      }
      checkCredential(input, credential);
      const created = await addAccount(call, secrets, input);
      call.reply.code(201);
      return created;
    }),
  );

  app.post(
    '/harness-accounts/:accountId/rotate',
    tenant(async (call) => {
      const account = await changeableAccount(call, parse(AccountParams, call.request.params).accountId);
      if (account.revokedAt) throw notFound('harness account');
      const { credential } = parse(RotateHarnessAccount, call.request.body);
      const refused = modeProblem(config, account.mode);
      if (refused !== null) throw new ApiError('auth_mode_not_allowed', refused);
      checkCredential(account, credential);
      return replaceCredential(call, secrets, account, credential);
    }),
  );

  // Deletes the credential for good. Sessions with the account fail their next turn.
  app.delete(
    '/harness-accounts/:accountId',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      const account = await changeableAccount(call, parse(AccountParams, call.request.params).accountId);
      if (!account.revokedAt) {
        await revokeHarnessAccount(trx, ctx, { accountId: account.id, now });
        await secrets.revoke(trx, ctx, account.secretId);
        await audit(call, 'revoke', account.id, { harness: account.harness });
      }
      return load(call, account.id);
    }),
  );
}

/** Stores a login whose form, mode and scope were checked, in the transaction of `call`. */
export async function addAccount(
  call: TenantCall,
  secrets: SecretStore,
  { harness, mode, label, scope, credential }: CreateHarnessAccount,
  detail: Record<string, unknown> = {},
): Promise<HarnessAccountView> {
  const { trx, ctx, now } = call;
  const ownerUserId = scope === 'personal' ? ctx.userId : null;
  const secretId = await secrets.put(trx, ctx, {
    kind: 'harness.credential',
    name: label,
    value: credential,
    ...(ownerUserId !== null && { ownerUserId }),
  });
  const created = await createHarnessAccount(trx, ctx, { ownerUserId, harness, mode, label, secretId, now });
  // Throwing also takes the secret back.
  if (!created.ok) throw new ApiError('conflict', 'an account with this label already exists');
  await audit(call, 'create', created.value.id, { harness, mode, scope, ...detail });
  return load(call, created.value.id);
}

/** Sessions with the account use the new credential from their next turn. */
export async function replaceCredential(
  call: TenantCall,
  secrets: SecretStore,
  account: HarnessAccount,
  credential: string,
  detail: Record<string, unknown> = {},
): Promise<HarnessAccountView> {
  const { version } = await secrets.rotate(call.trx, call.ctx, account.secretId, credential);
  await clearAccountCooling(call.trx, call.ctx, account.id);
  await forgetLimitsRead(call.trx, call.ctx, account.id);
  await audit(call, 'rotate', account.id, { harness: account.harness, version, ...detail });
  return load(call, account.id);
}

const scopeOf = (ownerUserId: string | null) => (ownerUserId === null ? 'organization' : 'personal');

const viewOf = (account: HarnessAccount, now: Date): HarnessAccountView => ({
  id: account.id,
  harness: account.harness,
  mode: account.mode,
  label: account.label,
  scope: scopeOf(account.ownerUserId),
  status: account.revokedAt ? 'revoked' : 'active',
  createdAt: account.createdAt.toISOString(),
  credential: credentialView(account.credential),
  rest:
    account.coolingUntil && account.coolingReason && account.coolingUntil > now
      ? { until: account.coolingUntil.toISOString(), reason: account.coolingReason }
      : null,
});

async function load({ trx, ctx, now }: TenantCall, accountId: string): Promise<HarnessAccountView> {
  const account = await getHarnessAccount(trx, ctx, accountId);
  if (!account) throw notFound('harness account');
  return viewOf(account, now);
}

/** An account the caller may change. Another user's looks like one that does not exist. */
export async function changeableAccount(call: TenantCall, accountId: string): Promise<HarnessAccount> {
  requirePermission(call, 'harness_account.manage_own');
  const account = await getHarnessAccount(call.trx, call.ctx, accountId);
  if (!account || (account.ownerUserId !== null && account.ownerUserId !== call.ctx.userId)) {
    throw notFound('harness account');
  }
  if (account.ownerUserId === null) {
    requirePermission(call, 'harness_account.manage', { type: 'harness_account', id: account.id });
  }
  return account;
}

function checkCredential(
  { harness, mode }: Pick<HarnessAccount, 'harness' | 'mode'>,
  credential: string,
): void {
  const problem = credentialProblem(harness, mode, credential);
  if (problem === null) return;
  throw new ApiError('validation_failed', 'the request is not valid', {
    details: { fields: [{ path: 'credential', message: problem }] },
  });
}

const audit = (call: TenantCall, action: string, accountId: string, detail: Record<string, unknown>) =>
  appendUserAction(
    call.trx,
    {
      ...call.ctx,
      action: `harness_account.${action}`,
      target: { type: 'harness_account', id: accountId },
      detail,
    },
    call.now,
  );
