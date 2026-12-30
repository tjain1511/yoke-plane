import { type LiveLimitsOutcome, PlanLimits, type RefreshedLimits } from '@yoke/contracts';
import {
  claimLimitsRead,
  getHarnessAccount,
  type HarnessAccount,
  type LimitsFailure,
  recordLimitsFailure,
  recordLiveLimits,
  type TenantContext,
  type Trx,
  withTenant,
} from '@yoke/db';
import { getHarnessAdapter, LimitsUnavailableError } from '@yoke/harness-adapters';
import { SecretUnavailableError } from '@yoke/secrets';
import type { FastifyBaseLogger } from 'fastify';
import type { ApiDependencies } from './dependencies.ts';
import { modeProblem } from './harness-accounts.ts';
import { notFound } from './http/errors.ts';
import { requirePermission, type TenantCall } from './http/tenant.ts';
import { loadSettings, withLoginSettings } from './settings.ts';
import { canReadLimits, SignInService } from './sign-in-service.ts';
import { accountLimits } from './token-report.ts';

/** A vendor is asked at most this often about one account, whoever opens its limits. */
const ASK_EVERY_MS = 60_000;

type Deps = Pick<ApiDependencies, 'config' | 'db' | 'clock' | 'secrets' | 'vendorFetch'>;

/** Asks vendors how much of a plan is used, when somebody opens its limits (ADR 0029). */
export class LiveLimits {
  readonly #deps: Deps;
  readonly #programs: SignInService;
  /** By account, so that requests at the same time share one question. */
  readonly #asking = new Map<string, Promise<LiveLimitsOutcome>>();

  constructor(deps: Deps) {
    this.#deps = deps;
    this.#programs = new SignInService(deps.config);
  }

  /** Why the vendor is not asked, or null when it may be. Throws when the caller may not use the account. */
  async check(
    call: TenantCall,
    accountId: string,
  ): Promise<{ account: HarnessAccount; not: LiveLimitsOutcome | null }> {
    const { trx, ctx } = call;
    requirePermission(call, 'harness_account.use');
    const account = await getHarnessAccount(trx, ctx, accountId);
    const usable = account && (account.ownerUserId === null || account.ownerUserId === ctx.userId);
    if (!usable || account.revokedAt) throw notFound('harness account');
    if (account.mode !== 'subscription_stored') throw notFound('subscription');
    const { config } = this.#deps;
    const settings = await loadSettings(trx, ctx, config, { userId: ctx.userId });
    const allowed =
      settings['usage.liveLimits'].value &&
      modeProblem(withLoginSettings(config, settings), account.mode) === null;
    const not = !allowed
      ? 'turned_off'
      : getHarnessAdapter(account.harness).readLimits || canReadLimits(config, account.harness)
        ? null
        : 'unsupported';
    return { account, not };
  }

  /** After `check`, outside of its transaction: the vendor may take seconds. */
  ask(ctx: TenantContext, account: HarnessAccount, log: FastifyBaseLogger): Promise<LiveLimitsOutcome> {
    const running = this.#asking.get(account.id);
    if (running) return running;
    const asking = this.#ask(ctx, account, log).finally(() => this.#asking.delete(account.id));
    this.#asking.set(account.id, asking);
    return asking;
  }

  /** The newest that is known, for the answer. */
  async view(call: TenantCall, accountId: string, outcome: LiveLimitsOutcome): Promise<RefreshedLimits> {
    const all = await accountLimits(call.trx, call.ctx, { everybody: false, now: call.now });
    const limits = all.find(({ account }) => account.id === accountId);
    if (!limits) throw notFound('harness account');
    return { outcome, limits };
  }

  async #ask(
    ctx: TenantContext,
    account: HarnessAccount,
    log: FastifyBaseLogger,
  ): Promise<LiveLimitsOutcome> {
    const { db, clock, vendorFetch } = this.#deps;
    const { id: accountId, harness } = account;
    const login = await withTenant(db, ctx, (trx) => this.#login(trx, ctx, account));
    if ('outcome' in login) return login.outcome;
    let limits: PlanLimits | undefined;
    let failure: LimitsFailure = 'unavailable';
    try {
      const adapter = getHarnessAdapter(harness);
      const answer = adapter.readLimits
        ? adapter.readLimits(login.value, vendorFetch)
        : this.#programs.limits(harness, login.value);
      limits = PlanLimits.parse(await answer);
    } catch (error) {
      const known = error instanceof LimitsUnavailableError;
      if (known) failure = error.reason;
      // Only what is certain to have no part of the login or the answer in it.
      const cause = known ? error.message : error instanceof Error ? error.name : 'unknown';
      log.warn({ harness, harnessAccountId: accountId, failure, cause }, 'the vendor gave no limits');
    }
    await withTenant(db, ctx, (trx) =>
      limits
        ? recordLiveLimits(trx, ctx, { accountId, now: clock.now(), limits })
        : recordLimitsFailure(trx, ctx, { accountId, failure }),
    );
    return limits ? 'live' : failure;
  }

  /** The login, for the one who is to ask now. Or what came of the last time. */
  async #login(
    trx: Trx,
    ctx: TenantContext,
    { id: accountId, secretId }: HarnessAccount,
  ): Promise<{ value: string } | { outcome: LiveLimitsOutcome }> {
    const now = this.#deps.clock.now();
    const claim = await claimLimitsRead(trx, ctx, { accountId, now, everyMs: ASK_EVERY_MS });
    if (!claim.claimed) return { outcome: claim.failure ?? 'live' };
    try {
      const use = { purpose: 'limits', userId: ctx.userId, context: { harnessAccountId: accountId } };
      return { value: await this.#deps.secrets.resolve(trx, ctx, secretId, use) };
    } catch (error) {
      if (!(error instanceof SecretUnavailableError)) throw error;
      return { outcome: 'unavailable' };
    }
  }
}
