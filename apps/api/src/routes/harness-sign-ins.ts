import {
  HarnessSignInAnswer,
  type HarnessSignInStart,
  type HarnessSignInStep,
  Id,
  StartHarnessSignIn,
} from '@yoke/contracts';
import {
  createHarnessSignIn,
  endHarnessSignIn,
  getHarnessSignIn,
  type HarnessSignInRecord,
  listHarnessAccounts,
  type TenantContext,
  withTenant,
} from '@yoke/db';
import { credentialEmail } from '@yoke/harness-adapters';
import { SecretUnavailableError } from '@yoke/secrets';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { signedIn } from '../auth/authenticate.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { modeProblem } from '../harness-accounts.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { requirePermission, runInTenant, stayMember, type TenantCall } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { loadSettings, withLoginSettings } from '../settings.ts';
import { canSignIn, signInFailed, SignInService } from '../sign-in-service.ts';
import { addAccount, changeableAccount, replaceCredential } from './harness-accounts.ts';

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config' | 'secrets' | 'newId'>;

/** The service decides when a sign-in ends, after some minutes for each step. This only bounds that. */
const LONGEST_MS = 15 * 60_000;
const Params = z.object({ signInId: Id });

/**
 * Connecting a subscription by signing in at its vendor, by people in their browsers. No transaction is
 * open while the service is asked. Takes no `Idempotency-Key`: every start makes a new address, and a
 * record would hold a hash of the code.
 */
export function registerHarnessSignInRoutes(app: FastifyInstance, deps: Deps): void {
  const { config, secrets, newId } = deps;
  const service = new SignInService(config);

  app.post('/harness-sign-ins', async (request, reply): Promise<HarnessSignInStart> => {
    signedIn(request);
    const id = newId();
    const { ctx, harness, replaced } = await runInTenant(deps, request, reply, async (call) => {
      const { trx, now } = call;
      requirePermission(call, 'harness_account.manage_own');
      const input = parse(StartHarnessSignIn, request.body);
      await stayMember(call);
      const target = await targetOf(call, input);
      const settings = await loadSettings(trx, call.ctx, config);
      const refused = modeProblem(withLoginSettings(config, settings), 'subscription_stored');
      if (refused !== null) throw new ApiError('auth_mode_not_allowed', refused);
      if (!canSignIn(config, target.harness)) {
        throw signInFailed('unavailable', `there is no sign-in for the ${target.harness} harness here`);
      }
      const expiresAt = new Date(now.getTime() + LONGEST_MS);
      const others = await createHarnessSignIn(trx, call.ctx, { id, ...target, expiresAt });
      return { ctx: call.ctx, harness: target.harness, replaced: others };
    });
    await Promise.all(replaced.map((other) => service.cancel(other)));
    try {
      return { id, ...(await service.start(id, harness)) };
    } catch (error) {
      await forget(ctx, id);
      throw error;
    }
  });

  app.post('/harness-sign-ins/:signInId', async (request, reply): Promise<HarnessSignInStep> => {
    signedIn(request);
    const answer = parse(HarnessSignInAnswer, request.body);
    const { signInId } = parse(Params, request.params);
    const ctx = await runInTenant(deps, request, reply, async (call) => {
      requirePermission(call, 'harness_account.manage_own');
      if (!(await getHarnessSignIn(call.trx, call.ctx, signInId))) throw notFound('sign-in');
      return call.ctx;
    });
    try {
      const step = await service.answer(signInId, answer);
      if (step.step === 'choose_plan') return step;
      const { email, credential } = step;
      return await runInTenant(deps, request, reply, async (call) => {
        await stayMember(call);
        const account = await store(call, signInId, email, credential);
        return { step: 'done', email, account };
      });
    } catch (error) {
      // Whatever went wrong, the program is over: the person starts again.
      await forget(ctx, signInId);
      throw error;
    }
  });

  app.delete('/harness-sign-ins/:signInId', async (request, reply) => {
    signedIn(request);
    const { signInId } = parse(Params, request.params);
    await runInTenant(deps, request, reply, async (call) => {
      requirePermission(call, 'harness_account.manage_own');
      if (!(await endHarnessSignIn(call.trx, call.ctx, signInId))) throw notFound('sign-in');
    });
    await service.cancel(signInId);
    return reply.code(204).send();
  });

  /** Puts the login into a new account, or into the one that it was for. */
  async function store(call: TenantCall, signInId: string, email: string | null, credential: string) {
    const { trx, ctx, now } = call;
    requirePermission(call, 'harness_account.manage_own');
    const signIn = await getHarnessSignIn(trx, ctx, signInId);
    if (!signIn || signIn.expiresAt <= now || !(await endHarnessSignIn(trx, ctx, signInId))) {
      throw signInFailed('expired', 'the sign-in has ended; start again');
    }
    const { harness, target } = signIn;
    // It may have been turned off meanwhile.
    const allowed = withLoginSettings(config, await loadSettings(trx, ctx, config));
    const refused = modeProblem(allowed, 'subscription_stored');
    if (refused !== null) throw new ApiError('auth_mode_not_allowed', refused);
    if ('label' in target) {
      const account = { harness, mode: 'subscription_stored', scope: 'personal', credential } as const;
      return addAccount(call, secrets, { ...account, label: target.label }, { via: 'sign_in' });
    }
    const account = await changeableAccount(call, target.accountId);
    if (account.revokedAt) throw notFound('harness account');
    const use = { purpose: 'harness_sign_in', userId: ctx.userId, context: { harnessAccountId: account.id } };
    // One that cannot be read, or does not say, is replaced: the person is allowed to do that anyway.
    const before = await secrets.resolve(trx, ctx, account.secretId, use).then(
      (current) => credentialEmail(harness, current),
      (error: unknown) => {
        if (error instanceof SecretUnavailableError) return null;
        throw error;
      },
    );
    if (before !== null && email !== null && before.toLowerCase() !== email.toLowerCase()) {
      throw signInFailed(
        'wrong_account',
        `this account belongs to ${before}, and you signed in as ${email}; add another account for that one`,
      );
    }
    return replaceCredential(call, secrets, account, credential, { via: 'sign_in' });
  }

  async function forget(ctx: TenantContext, signInId: string): Promise<void> {
    await service.cancel(signInId);
    await withTenant(deps.db, ctx, (trx) => endHarnessSignIn(trx, ctx, signInId));
  }
}

/** What the sign-in is for. Checked now, so that nobody signs in for nothing. */
async function targetOf(
  call: TenantCall,
  input: StartHarnessSignIn,
): Promise<Pick<HarnessSignInRecord, 'harness' | 'target'>> {
  if ('accountId' in input) {
    const account = await changeableAccount(call, input.accountId);
    if (account.revokedAt) throw notFound('harness account');
    if (account.mode !== 'subscription_stored') {
      throw new ApiError('validation_failed', 'only the login of a subscription is replaced by signing in');
    }
    return { harness: account.harness, target: { accountId: account.id } };
  }
  const { harness, label } = input;
  const taken = (await listHarnessAccounts(call.trx, call.ctx)).some(
    (account) => account.ownerUserId !== null && account.harness === harness && account.label === label,
  );
  if (taken) throw new ApiError('conflict', 'an account with this label already exists');
  return { harness, target: { label } };
}
