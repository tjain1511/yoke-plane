import { setTimeout as sleep } from 'node:timers/promises';
import { createOutboundFetch, type OutboundFetch } from '@yoke/config/outbound';
import type { AwsSignInView, SecretSourceConfig } from '@yoke/contracts';
import {
  type AwsSignIn,
  claimAwsSignIn,
  clearSecretSourceFailures,
  createAwsSignIn,
  type Db,
  listAwsSignIns,
  removeAwsSignIns,
  type SecretSourceRecord,
  type TenantContext,
  type TenantScope,
  type Trx,
  updateAwsSignIn,
  withTenant,
} from '@yoke/db';
import { afterAwsAnswer, awsTokenIsDue, type Clock } from '@yoke/domain';
import { type SecretStore, SecretUnavailableError } from '@yoke/secrets';
import {
  type AwsDeviceCode,
  AwsLogin,
  AwsSignedOutError,
  type AwsSso,
  type AwsTokens,
  createAwsSso,
  PendingAwsLogin,
  type SecretSource,
  SourceError,
  type SourceUse,
} from '@yoke/secrets/sources';
import type { ApiConfig } from './config.ts';

type AwsSsoConfig = Extract<SecretSourceConfig, { kind: 'aws_sso' }>;

/** Ends a login at AWS. Never rejects because of AWS. */
export type SignOut = () => Promise<void>;

interface WantedLogin {
  sourceId: string;
  /** Refuses the login of anybody else. */
  onlyUserId?: string;
  sessionId?: string;
}

const TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 1024 * 1024;
/** Longer than one request to AWS can take, so that nobody renews the same login beside it. */
const CLAIM_MS = 20_000;
/** How often to look whether another process has renewed the login. */
const WAIT_MS = 250;
/** Clocks differ a little. */
const SLACK_MS = 60_000;

/**
 * Logins of people at AWS IAM Identity Center, one for each connection. Keeps them alive, and makes keys with
 * them. Never holds a transaction open while AWS answers.
 */
export class AwsSignIns {
  readonly #db: Db;
  readonly #clock: Clock;
  readonly #secrets: SecretStore;
  readonly #fetch: OutboundFetch;
  readonly #endpoint: string | undefined;

  constructor({
    db,
    clock,
    secrets,
    config,
  }: {
    db: Db;
    clock: Clock;
    secrets: SecretStore;
    config: Pick<ApiConfig, 'YOKE_AWS_SSO_ENDPOINT'>;
  }) {
    this.#db = db;
    this.#clock = clock;
    this.#secrets = secrets;
    this.#endpoint = config.YOKE_AWS_SSO_ENDPOINT;
    this.#fetch = createOutboundFetch({
      // The addresses are those of AWS, unless the operator chose another one.
      allowPrivate: this.#endpoint !== undefined,
      timeoutMs: TIMEOUT_MS,
      maxResponseBytes: MAX_ANSWER_BYTES,
    });
  }

  #aws(): AwsSso {
    return createAwsSso({
      fetch: this.#fetch,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      endpoint: this.#endpoint,
    });
  }

  /** Asks AWS for a code. Rejects with a `SourceError`. */
  begin({ ssoRegion, startUrl }: AwsSsoConfig): Promise<AwsDeviceCode> {
    return this.#aws().begin(ssoRegion, startUrl);
  }

  /** Stores the code for the caller. The login before it is gone, as `forget` says. */
  async store(
    trx: Trx,
    ctx: TenantContext,
    source: SecretSourceRecord,
    code: AwsDeviceCode,
  ): Promise<SignOut | null> {
    const signOut = await this.forget(trx, ctx, source.id);
    const now = this.#clock.now();
    const { userCode, verificationUri, pollSeconds, expiresInSeconds } = code;
    await createAwsSignIn(trx, ctx, {
      sourceId: source.id,
      secretId: await this.#secrets.put(trx, ctx, {
        kind: 'aws_sign_in',
        name: source.name,
        value: JSON.stringify(code.login),
        ...(source.ownerUserId !== null && { ownerUserId: source.ownerUserId }),
      }),
      ...{ userCode, verificationUri, pollSeconds, now },
      expiresAt: endOf(now, expiresInSeconds),
    });
    return signOut;
  }

  /** Asks AWS whether the person is done, unless it is too early. Rejects with a `SourceError`. */
  async poll(ctx: TenantContext, sourceId: string): Promise<'signed_in' | 'ended' | 'pending'> {
    const claimed = await withTenant(this.#db, ctx, async (trx) => {
      const [signIn] = await listAwsSignIns(trx, ctx, { sourceId });
      // Only the one who has the code can confirm it, so nobody else has to ask.
      if (signIn?.status !== 'pending' || signIn.userId !== ctx.userId) return undefined;
      const now = this.#clock.now();
      const until = new Date(now.getTime() + CLAIM_MS);
      if (!(await claimAwsSignIn(trx, ctx, signIn, { now, until }))) return undefined;
      const use = { purpose: 'aws.sign_in', userId: ctx.userId, context: { secretSourceId: sourceId } };
      const value = await this.#secrets.resolve(trx, ctx, signIn.secretId, { ...use, repeated: true });
      return { signIn, pending: PendingAwsLogin.parse(JSON.parse(value)) };
    });
    if (!claimed) return 'pending';
    const { signIn, pending } = claimed;
    let result: Awaited<ReturnType<AwsSso['poll']>>;
    try {
      result = await this.#aws().poll(pending);
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      // It may answer the next time. The code ends by itself.
      result = { answer: { type: 'waiting' } };
    }
    const tokens = 'login' in result ? result : null;
    return withTenant(this.#db, ctx, async (trx) => {
      const now = this.#clock.now();
      const { pollSeconds, expiresAt: codeExpiresAt } = signIn;
      const answer = 'login' in result ? ({ type: 'signed_in' } as const) : result.answer;
      const next = afterAwsAnswer({ pollSeconds, codeExpiresAt }, answer, now);
      const stored = await updateAwsSignIn(
        trx,
        ctx,
        { id: signIn.id, from: 'pending' },
        {
          ...next,
          nextAskAt: new Date(now.getTime() + (tokens ? 0 : next.pollSeconds * 1000)),
          ...(tokens && { signedInAt: now, ...endsOf(now, tokens) }),
        },
      );
      if (!stored) return 'pending';
      if (tokens) {
        await this.#secrets.rotate(trx, ctx, signIn.secretId, JSON.stringify(tokens.login));
        await clearSecretSourceFailures(trx, ctx, [sourceId]);
      } else if (next.status === 'ended') await this.#secrets.revoke(trx, ctx, signIn.secretId);
      return next.status;
    });
  }

  /** Deletes the login here. Returns what signs it out at AWS too, for after the transaction. */
  async forget(trx: Trx, tenant: TenantScope, sourceId: string): Promise<SignOut | null> {
    const [signIn] = await listAwsSignIns(trx, tenant, { sourceId });
    if (!signIn) return null;
    const login = signIn.status === 'signed_in' ? await this.#lastLogin(trx, tenant, signIn) : null;
    for (const secretId of await removeAwsSignIns(trx, tenant, { sourceId })) {
      await this.#secrets.revoke(trx, tenant, secretId);
    }
    if (!login) return null;
    return async () => {
      try {
        await this.#aws().signOut(login);
      } catch (error) {
        // The tokens are gone here, and the one that AWS knows ends within the hour.
        if (!(error instanceof SourceError)) throw error;
      }
    };
  }

  /** To sign it out with. One that cannot be read any more can still be deleted. */
  async #lastLogin(trx: Trx, tenant: TenantScope, signIn: AwsSignIn): Promise<AwsLogin | null> {
    try {
      const use = { purpose: 'aws.sign_out', context: { secretSourceId: signIn.sourceId } };
      return AwsLogin.parse(JSON.parse(await this.#secrets.resolve(trx, tenant, signIn.secretId, use)));
    } catch (error) {
      if (error instanceof SecretUnavailableError) return null;
      throw error;
    }
  }

  /** What the caller can use in AWS. Only for a login of their own. */
  accounts(ctx: TenantContext, sourceId: string): Promise<{ id: string; name: string }[]> {
    return this.#withLogin(ctx, { sourceId, onlyUserId: ctx.userId }, (aws, login) => aws.accounts(login));
  }
  roles(ctx: TenantContext, sourceId: string, accountId: string): Promise<{ name: string }[]> {
    return this.#withLogin(ctx, { sourceId, onlyUserId: ctx.userId }, (aws, login) =>
      aws.roles(login, accountId),
    );
  }

  /** The keys of a connection, as every other kind of source gives its values. */
  open(config: AwsSsoConfig, use: SourceUse, maxSeconds: number): SecretSource {
    const resolve = async () => {
      const { accountId, roleName } = config;
      if (accountId === undefined || roleName === undefined) {
        throw new SourceError('no account and permission set were chosen for it yet');
      }
      const { sourceId, sessionId } = use;
      const found = await this.#withLogin(use, { sourceId, sessionId }, (aws, login) =>
        aws.keys(login, { accountId, roleName }),
      );
      if (found.expiresAt.getTime() - this.#clock.now().getTime() > maxSeconds * 1000 + SLACK_MS) {
        throw new SourceError(
          'keys of its permission set work for longer than the settings allow; shorten its session duration in AWS or raise the limit',
        );
      }
      return found;
    };
    return {
      resolve,
      check: async () => {
        await resolve();
      },
    };
  }

  /** Runs `work` with a login that is good for a while. Notes it when AWS says that it has ended. */
  async #withLogin<T>(
    tenant: TenantScope,
    wanted: WantedLogin,
    work: (aws: AwsSso, login: AwsLogin) => Promise<T>,
  ): Promise<T> {
    const { id, login } = await this.#login(tenant, wanted);
    try {
      return await work(this.#aws(), login);
    } catch (error) {
      if (error instanceof AwsSignedOutError) await this.#end(tenant, id);
      throw error;
    }
  }

  async #login(
    tenant: TenantScope,
    { sourceId, onlyUserId, sessionId }: WantedLogin,
  ): Promise<{ id: string; login: AwsLogin }> {
    // Real time, also in tests that stop the clock.
    const deadline = Date.now() + TIMEOUT_MS;
    for (;;) {
      const found = await withTenant(this.#db, tenant, async (trx) => {
        const [signIn] = await listAwsSignIns(trx, tenant, { sourceId });
        if (!signIn || signIn.status === 'pending')
          throw new SourceError('nobody has signed in to AWS for it yet', 'sign_in_required');
        if (onlyUserId !== undefined && signIn.userId !== onlyUserId) {
          throw new SourceError('only whoever signed in to AWS can choose from their accounts');
        }
        if (signIn.status === 'ended') throw new AwsSignedOutError();
        const value = await this.#secrets
          .resolve(trx, tenant, signIn.secretId, {
            purpose: sessionId === undefined ? 'aws.accounts' : 'aws.keys',
            context: { secretSourceId: sourceId, ...(sessionId !== undefined && { sessionId }) },
          })
          .catch((error: unknown) => {
            if (!(error instanceof SecretUnavailableError)) throw error;
            throw new SourceError('its stored sign-in cannot be read', 'sign_in_required');
          });
        const login = AwsLogin.parse(JSON.parse(value));
        const now = this.#clock.now();
        const entry = { id: signIn.id, login, good: signIn.expiresAt > now };
        if (!awsTokenIsDue(signIn.expiresAt, now)) return { ...entry, renew: false };
        if (login.refreshToken === undefined) return { ...entry, renew: !entry.good };
        const until = new Date(now.getTime() + CLAIM_MS);
        const claimed = await claimAwsSignIn(trx, tenant, signIn, { now, until });
        return { ...entry, renew: claimed !== undefined, waits: !claimed && !entry.good };
      });
      if (found.renew) return this.#renew(tenant, found);
      if (!('waits' in found && found.waits)) return found;
      if (Date.now() > deadline) throw new SourceError('AWS did not answer in time');
      await sleep(WAIT_MS);
    }
  }

  async #renew(
    tenant: TenantScope,
    { id, login, good }: { id: string; login: AwsLogin; good: boolean },
  ): Promise<{ id: string; login: AwsLogin }> {
    let tokens: Awaited<ReturnType<AwsSso['renew']>>;
    try {
      tokens = await this.#aws().renew(login);
    } catch (error) {
      if (error instanceof AwsSignedOutError) await this.#end(tenant, id);
      else if (error instanceof SourceError) {
        // The next one tries again, and the token that there is may be good for some minutes more.
        const nextAskAt = this.#clock.now();
        await withTenant(this.#db, tenant, (trx) =>
          updateAwsSignIn(trx, tenant, { id, from: 'signed_in' }, { status: 'signed_in', nextAskAt }),
        );
        if (good) return { id, login };
      }
      throw error;
    }
    await withTenant(this.#db, tenant, async (trx) => {
      const now = this.#clock.now();
      const change = { status: 'signed_in', ...endsOf(now, tokens), nextAskAt: now } as const;
      const signIn = await this.#find(trx, tenant, id);
      if (!signIn || !(await updateAwsSignIn(trx, tenant, { id, from: 'signed_in' }, change))) return;
      await this.#secrets.rotate(trx, tenant, signIn.secretId, JSON.stringify(tokens.login));
    });
    return { id, login: tokens.login };
  }

  async #end(tenant: TenantScope, id: string): Promise<void> {
    await withTenant(this.#db, tenant, async (trx) => {
      const signIn = await this.#find(trx, tenant, id);
      if (signIn?.status !== 'signed_in') return;
      const change = { status: 'ended', problem: 'AWS ended the sign-in' } as const;
      if (
        !(await updateAwsSignIn(
          trx,
          tenant,
          { id, from: 'signed_in' },
          { ...change, nextAskAt: this.#clock.now() },
        ))
      )
        return;
      await this.#secrets.revoke(trx, tenant, signIn.secretId);
    });
  }

  async #find(trx: Trx, tenant: TenantScope, id: string): Promise<AwsSignIn | undefined> {
    return (await listAwsSignIns(trx, tenant)).find((signIn) => signIn.id === id);
  }
}

const endOf = (now: Date, seconds: number): Date => new Date(now.getTime() + seconds * 1000);

/** AWS renews a login with a refresh token until the session of the person ends, and says that to nobody. */
const endsOf = (now: Date, { login, expiresInSeconds }: AwsTokens) => {
  const expiresAt = endOf(now, expiresInSeconds);
  return { expiresAt, endsAt: login.refreshToken === undefined ? expiresAt : null };
};

/** A login whose time is up has ended, also when nobody has asked AWS since. */
export function awsSignInState(
  { status, endsAt }: Pick<AwsSignIn, 'status' | 'endsAt'>,
  now: Date,
): AwsSignIn['status'] {
  return status === 'signed_in' && endsAt !== null && endsAt <= now ? 'ended' : status;
}

/** The code is shown to nobody but the one who asked for it: whoever confirms it lends their rights. */
export function awsSignInView(
  signIn: AwsSignIn,
  user: AwsSignInView['user'],
  viewerId: string,
  now: Date,
): AwsSignInView {
  const { pollSeconds } = signIn;
  const status = awsSignInState(signIn, now);
  const own = status === 'pending' && signIn.userId === viewerId;
  return {
    status,
    user,
    verificationUri: own ? signIn.verificationUri : null,
    userCode: own ? signIn.userCode : null,
    codeExpiresAt: status === 'pending' ? signIn.expiresAt.toISOString() : null,
    pollSeconds,
    signedInAt: signIn.signedInAt?.toISOString() ?? null,
    endsAt: signIn.endsAt?.toISOString() ?? null,
    problem: signIn.problem ?? (status === 'ended' ? 'AWS ended the sign-in' : null),
  };
}
