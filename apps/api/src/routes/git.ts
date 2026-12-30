import {
  CheckGitAccount,
  ConnectGitToken,
  type GitAccountAuth,
  type GitAccountCheck,
  GitAccountListQuery,
  type GitAccountView,
  type GitAppView,
  GitBranchQuery,
  type GitConnectResult,
  type GitConnectStart,
  GitHostKind,
  type GitHostView,
  type GitProblem,
  GitRepositoryQuery,
  Id,
  isAtGitHost,
  PutGitApp,
  ResolveGitAddress,
  type ResolvedGitAddress,
  StartGitConnect,
} from '@yoke/contracts';
import {
  claimGitConnect,
  connectGitAccount,
  createGitConnect,
  deleteGitApp,
  disconnectGitAccount,
  findWebSession,
  getGitAccount,
  getGitApp,
  getMembershipRole,
  type GitAccount,
  type GitConnect,
  holdMembership,
  listGitAccounts,
  listUserOrganizations,
  listUserRefs,
  putGitApp,
  type TenantContext,
  type Trx,
  updateGitAccount,
  withTenant,
} from '@yoke/db';
import { can, gitDenial, type ResolvedSettings } from '@yoke/domain';
import { type GitHostApp, GitHostError, type GitHostUser } from '@yoke/git-hosts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { appendUserAction, auditUserAction } from '../audit.ts';
import { SESSION_COOKIE, signedIn } from '../auth/authenticate.ts';
import { gitConnectVerifier, type SessionKeys } from '../auth/keys.ts';
import type { ApiDependencies } from '../dependencies.ts';
import type { EndingGitGrant, GitAccounts } from '../git-accounts.ts';
import { resolveAddress } from '../git-addresses.ts';
import { answered, apiErrorOf } from '../git-errors.ts';
import { gitHostOf, installationApp } from '../git-hosts.ts';
import { needsReconnect, requireGitUse } from '../git-repositories.ts';
import { ApiError, notFound } from '../http/errors.ts';
import {
  type Caller,
  requirePermission,
  runInTenant,
  stayMember,
  type TenantCall,
  type TenantRoutes,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { loadSettings } from '../settings.ts';

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config' | 'secrets'>;

const HostParams = z.object({ host: GitHostKind });
const AccountParams = z.object({ gitAccountId: Id });

/** Enough to sign in at the host, with a second factor. */
const CONNECT_MS = 10 * 60_000;
const CALLBACK_PATH = '/oauth/git/callback';
const callbackUrlOf = ({ YOKE_PUBLIC_URL }: Deps['config']): string =>
  new URL(CALLBACK_PATH, YOKE_PUBLIC_URL).href;

async function viewsOf(
  { trx, ctx, now }: Pick<TenantCall, 'trx' | 'ctx' | 'now'>,
  accounts: readonly GitAccount[],
): Promise<GitAccountView[]> {
  const people = await listUserRefs(
    trx,
    ctx,
    accounts.map(({ userId }) => userId),
  );
  return accounts.map((account) => ({
    id: account.id,
    host: account.host,
    auth: account.auth,
    login: account.login,
    displayName: account.displayName,
    status: needsReconnect(account, now) ? 'reconnect_required' : 'connected',
    expiresAt: account.expiresAt?.toISOString() ?? null,
    user: people.get(account.userId) ?? null,
    createdAt: account.connectedAt.toISOString(),
  }));
}

/** Stores what somebody connected, in place of what they had for the same person at the host. */
async function storeAccount(
  { trx, ctx, now }: Pick<TenantCall, 'trx' | 'now'> & { ctx: TenantContext },
  { secrets }: Pick<Deps, 'secrets'>,
  git: GitAccounts,
  input: {
    host: GitHostKind;
    auth: GitAccountAuth;
    user: GitHostUser;
    value: string;
    expiresAt: Date | null;
  },
): Promise<{ account: GitAccount; ending: EndingGitGrant[] }> {
  const { host, auth, user, value, expiresAt } = input;
  const before = (await listGitAccounts(trx, ctx, { userId: ctx.userId })).find(
    (account) => isAtGitHost(account, host) && account.hostUserId === user.id,
  );
  // Authorizing the App again goes on with the same authorization at the host, so that one stays.
  const ending = before && auth === 'token' ? await git.takeGrants(trx, ctx, [before]) : [];
  const secretId = await secrets.put(trx, ctx, {
    kind: 'git.account',
    name: `${host}/${user.login}`,
    value,
    ownerUserId: ctx.userId,
  });
  const { account, replacedSecretId } = await connectGitAccount(trx, ctx, {
    host,
    hostUserId: user.id,
    login: user.login,
    displayName: user.displayName,
    auth,
    secretId,
    expiresAt,
    now,
  });
  if (before && replacedSecretId !== null) await secrets.revoke(trx, ctx, replacedSecretId);
  await appendUserAction(
    trx,
    {
      ...ctx,
      action: 'git_account.connect',
      target: { type: 'git_account', id: account.id },
      detail: { host, auth, login: user.login, expiresAt: expiresAt?.toISOString() ?? null },
    },
    now,
  );
  return { account, ending };
}

/**
 * The git hosts, the App with which people connect, their accounts, and what those reach. Takes no
 * `Idempotency-Key` where a secret comes in, because its record would hold a hash of the secret.
 */
export function registerGitRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  deps: Deps,
  keys: SessionKeys,
  git: GitAccounts,
): void {
  const { config, secrets } = deps;
  const settingsOf = ({ trx, ctx }: TenantCall) => loadSettings(trx, ctx, config, { userId: ctx.userId });
  const isAllowed =
    (settings: ResolvedSettings, { host, auth }: Pick<GitAccount, 'host' | 'auth'>) =>
    (fullName: string) =>
      gitDenial(settings, { host, auth, fullName }) === undefined;

  app.get(
    '/git/hosts',
    tenant(async (call) => {
      requirePermission(call, 'git_account.use');
      const settings = await settingsOf(call);
      const items = await Promise.all(
        GitHostKind.options.map(async (kind): Promise<GitHostView> => {
          const host = gitHostOf(config, kind);
          const known = (await getGitApp(call.trx, call.ctx, kind)) ?? installationApp(config, kind);
          return {
            host: kind,
            name: host.name,
            webUrl: host.webUrl,
            enabled: settings['git.enabledHosts'].value.includes(kind),
            appAvailable: known !== undefined,
            appSupported: host.takesApp,
            installUrl: known ? host.installUrl(known.slug) : null,
            personalTokensAllowed: settings['git.allowPersonalTokens'].value,
            newTokenUrl: host.newTokenUrl,
            publicUrlsAllowed: settings['git.allowPublicUrls'].value,
            allowedOwners: settings['git.allowedOwners'].value
              .filter((owner) => owner.startsWith(`${kind}/`))
              .map((owner) => owner.slice(kind.length + 1)),
          };
        }),
      );
      return { items, nextCursor: null };
    }),
  );

  // ---------------------------------------------------------------- The App

  const appView = async ({ trx, ctx }: TenantCall, host: GitHostKind): Promise<GitAppView> => {
    const own = await getGitApp(trx, ctx, host);
    return {
      host,
      callbackUrl: callbackUrlOf(config),
      app: own ? { slug: own.slug, clientId: own.clientId, updatedAt: own.updatedAt.toISOString() } : null,
      installationHasApp: installationApp(config, host) !== undefined,
    };
  };
  const hostOfApp = (call: TenantCall): GitHostKind => {
    requirePermission(call, 'git_app.manage');
    const { host } = parse(HostParams, call.request.params);
    if (!git.host(host).takesApp) throw notFound('App');
    return host;
  };

  /**
   * What people authorized the App for that serves them now, before another one takes its place. They
   * have to connect again.
   */
  async function endAll({ trx, ctx, now }: TenantCall, host: GitHostKind): Promise<EndingGitGrant[]> {
    const accounts = (await listGitAccounts(trx, ctx)).filter(
      (account) => isAtGitHost(account, host) && account.auth === 'app',
    );
    const ending = await git.takeGrants(trx, ctx, accounts);
    for (const { id } of accounts) await updateGitAccount(trx, ctx, id, { reconnectRequiredAt: now });
    return ending;
  }

  app.get(
    '/git/apps/:host',
    tenant((call) => appView(call, hostOfApp(call))),
  );

  app.put('/git/apps/:host', async (request, reply) => {
    const { ctx, ending, view } = await runInTenant(deps, request, reply, async (call) => {
      const host = hostOfApp(call);
      const { trx, now } = call;
      await stayMember(call);
      const { slug, clientId, clientSecret } = parse(PutGitApp, request.body);
      const before = await getGitApp(trx, call.ctx, host);
      const same = before?.clientId === clientId ? before : undefined;
      if (clientSecret === undefined && !same) {
        throw new ApiError('validation_failed', 'the request is not valid', {
          details: { fields: [{ path: 'clientSecret', message: 'needed for a new client ID' }] },
        });
      }
      const serving = before?.clientId ?? installationApp(config, host)?.clientId;
      const signIns = serving === undefined || serving === clientId ? [] : await endAll(call, host);
      let clientSecretId = same?.clientSecretId;
      if (clientSecret !== undefined) {
        if (clientSecretId !== undefined) await secrets.rotate(trx, call.ctx, clientSecretId, clientSecret);
        else {
          clientSecretId = await secrets.put(trx, call.ctx, {
            kind: 'git.app_client',
            name: slug,
            value: clientSecret,
          });
        }
      }
      if (clientSecretId === undefined) throw new Error('an App has no client secret');
      await putGitApp(trx, call.ctx, { host, slug, clientId, clientSecretId, updatedAt: now });
      if (before && !same) await secrets.revoke(trx, call.ctx, before.clientSecretId);
      await appendUserAction(
        trx,
        {
          ...call.ctx,
          action: 'git_app.configure',
          target: { type: 'git_app', id: null },
          detail: { host, slug, clientId, secretChanged: clientSecret !== undefined, ended: signIns.length },
        },
        now,
      );
      return { ctx: call.ctx, ending: signIns, view: await appView(call, host) };
    });
    await git.endGrants(ctx, ending, request.log);
    return view;
  });

  app.delete('/git/apps/:host', async (request, reply) => {
    const { ctx, ending } = await runInTenant(deps, request, reply, async (call) => {
      const host = hostOfApp(call);
      const { trx, now } = call;
      const before = await getGitApp(trx, call.ctx, host);
      if (!before) throw notFound('App');
      const next = installationApp(config, host);
      const signIns = next?.clientId === before.clientId ? [] : await endAll(call, host);
      await deleteGitApp(trx, call.ctx, host);
      await secrets.revoke(trx, call.ctx, before.clientSecretId);
      await appendUserAction(
        trx,
        {
          ...call.ctx,
          action: 'git_app.remove',
          target: { type: 'git_app', id: null },
          detail: { host, clientId: before.clientId, ended: signIns.length },
        },
        now,
      );
      return { ctx: call.ctx, ending: signIns };
    });
    await git.endGrants(ctx, ending, request.log);
    return reply.code(204).send();
  });

  // ---------------------------------------------------------------- Accounts

  app.get(
    '/git/accounts',
    tenant(async (call) => {
      const { owner } = parse(GitAccountListQuery, call.request.query);
      const { trx, ctx } = call;
      requirePermission(call, owner === 'all' ? 'git_account.read_all' : 'git_account.use');
      const accounts = await listGitAccounts(trx, ctx, owner === 'all' ? {} : { userId: ctx.userId });
      return { items: await viewsOf(call, accounts), nextCursor: null };
    }),
  );

  // The token is tried before anything is stored.
  app.post('/git/accounts', async (request, reply) => {
    const { host: kind, token } = await runInTenant(deps, request, reply, async (call) => {
      requirePermission(call, 'git_account.manage_own');
      const input = parse(ConnectGitToken, request.body);
      requireGitUse(await settingsOf(call), { host: input.host, auth: 'token' });
      return input;
    });
    const host = git.host(kind);
    const user = await answered(
      (async () => {
        if (host.isPersonalToken(token)) return host.viewer(token);
        throw new GitHostError('token_kind', `this is not a kind of token that is taken for ${host.name}`);
      })(),
    ).catch((error: unknown) => {
      // The person has no account yet that could be connected again.
      if (error instanceof ApiError && error.code === 'git_account_required') {
        throw new ApiError('git_host_failed', `${host.name} does not accept this token`, {
          details: { reason: 'token_refused' satisfies GitProblem },
        });
      }
      throw error;
    });
    const { ctx, view, ending } = await runInTenant(deps, request, reply, async (call) => {
      requirePermission(call, 'git_account.manage_own');
      await stayMember(call);
      requireGitUse(await settingsOf(call), { host: kind, auth: 'token' });
      const stored = await storeAccount(call, deps, git, {
        host: kind,
        auth: 'token',
        user,
        value: token,
        expiresAt: user.tokenExpiresAt,
      });
      const [connected] = await viewsOf(call, [stored.account]);
      return { ctx: call.ctx, view: connected, ending: stored.ending };
    });
    await git.endGrants(ctx, ending, request.log);
    return reply.code(201).send(view);
  });

  app.post(
    '/git/accounts/oauth/start',
    tenant(async (call): Promise<GitConnectStart> => {
      signedIn(call.request);
      requirePermission(call, 'git_account.manage_own');
      await stayMember(call);
      const { trx, ctx, now } = call;
      const { host: kind } = parse(StartGitConnect, call.request.body ?? {});
      requireGitUse(await settingsOf(call), { host: kind, auth: 'app' });
      const host = git.host(kind);
      const known = await git.app(trx, ctx, kind, {
        purpose: 'git_connect',
        userId: ctx.userId,
        context: { host: kind },
      });
      if (!known) {
        const why = host.takesApp
          ? `an admin has to enter a ${host.name} App first`
          : `${host.name} accounts are connected with a token`;
        throw apiErrorOf(new GitHostError('app_required', why));
      }
      const expiresAt = new Date(now.getTime() + CONNECT_MS);
      const { clientId } = known;
      const state = await createGitConnect(trx, ctx, { host: kind, clientId, expiresAt, now });
      return {
        authorizationUrl: host.authorizationUrl(known, {
          redirectUri: callbackUrlOf(config),
          state,
          verifier: gitConnectVerifier(keys, state),
        }),
        expiresAt: expiresAt.toISOString(),
      };
    }),
  );

  /** One of the caller's own. Somebody else's looks like one that does not exist, for an admin too. */
  async function ownAccount({ trx, ctx, request }: TenantCall): Promise<GitAccount> {
    const { gitAccountId } = parse(AccountParams, request.params);
    const account = await getGitAccount(trx, ctx, gitAccountId);
    if (account?.userId !== ctx.userId || account.revokedAt) throw notFound('git account');
    return account;
  }

  app.delete('/git/accounts/:gitAccountId', async (request, reply) => {
    const { ctx, ending } = await runInTenant(deps, request, reply, async (call) => {
      requirePermission(call, 'git_account.manage_own');
      const account = await ownAccount(call);
      const { trx, now } = call;
      const grants = await git.takeGrants(trx, call.ctx, [account]);
      await disconnectGitAccount(trx, call.ctx, { accountId: account.id, now });
      await secrets.revoke(trx, call.ctx, account.secretId);
      const { host, auth, login } = account;
      await appendUserAction(
        trx,
        {
          ...call.ctx,
          action: 'git_account.disconnect',
          target: { type: 'git_account', id: account.id },
          detail: { host, auth, login },
        },
        now,
      );
      return { ctx: call.ctx, ending: grants };
    });
    await git.endGrants(ctx, ending, request.log);
    return reply.code(204).send();
  });

  /** Checks in a transaction, and leaves the request to the host for after it. */
  const usableAccount = (call: TenantCall) =>
    (async (): Promise<{ ctx: Caller; account: GitAccount; settings: ResolvedSettings }> => {
      requirePermission(call, 'git_account.use');
      const account = await ownAccount(call);
      const settings = await settingsOf(call);
      requireGitUse(settings, account);
      return { ctx: call.ctx, account, settings };
    })();

  /** Tries the account at its host now, also one that has to be connected again. */
  app.post('/git/accounts/:gitAccountId/check', async (request, reply): Promise<GitAccountCheck> => {
    const { repository } = parse(CheckGitAccount, request.body ?? {});
    const { ctx, account, settings } = await runInTenant(deps, request, reply, usableAccount);
    if (repository !== undefined) requireGitUse(settings, { ...account, fullName: repository });
    const found = await answered(git.check(ctx, account, repository));
    const [view] = await runInTenant(deps, request, reply, async (call) =>
      viewsOf(call, [await ownAccount(call)]),
    );
    if (!view) throw notFound('git account');
    return { account: view, ...found };
  });

  /** What somebody typed or pasted, as a repository that a session can have. */
  app.post('/git/resolve', async (request, reply): Promise<ResolvedGitAddress> => {
    const { address, host, accountId } = parse(ResolveGitAddress, request.body);
    const { ctx, now, accounts, settings } = await runInTenant(deps, request, reply, async (call) => {
      requirePermission(call, 'git_account.use');
      const { trx, ctx: caller } = call;
      return {
        ctx: caller,
        now: call.now,
        accounts: await listGitAccounts(trx, caller, { userId: caller.userId }),
        settings: await settingsOf(call),
      };
    });
    if (accountId !== undefined && !accounts.some(({ id }) => id === accountId))
      throw notFound('git account');
    const enabled = settings['git.enabledHosts'].value;
    const usable = accounts
      .filter((account) => !needsReconnect(account, now) && !gitDenial(settings, account))
      .sort((a, b) => Number(b.id === accountId) - Number(a.id === accountId));
    return answered(
      resolveAddress(git, ctx, {
        address,
        host,
        // One that is not allowed is known too, so that it can be named.
        hosts: [...GitHostKind.options].sort(
          (a, b) => Number(enabled.includes(b)) - Number(enabled.includes(a)),
        ),
        accounts: usable,
        publicAllowed: settings['git.allowPublicUrls'].value,
        requireAllowed: (kind, fullName) => {
          requireGitUse(settings, { host: kind, auth: 'app', fullName });
        },
      }),
    );
  });

  app.get('/git/accounts/:gitAccountId/repositories', async (request, reply) => {
    const query = parse(GitRepositoryQuery, request.query);
    const { ctx, account, settings } = await runInTenant(deps, request, reply, usableAccount);
    return answered(git.repositories(ctx, account, { ...query, isAllowed: isAllowed(settings, account) }));
  });

  app.get('/git/accounts/:gitAccountId/branches', async (request, reply) => {
    const query = parse(GitBranchQuery, request.query);
    const { ctx, account, settings } = await runInTenant(deps, request, reply, usableAccount);
    requireGitUse(settings, { ...account, fullName: query.repository });
    if (!git.host(account.host).isRepositoryName(query.repository)) throw notFound('repository');
    return answered(git.branches(ctx, account, query));
  });
}

/** Connecting did not work. Its reason is all that the browser is told. */
const failed = (reason: GitProblem, message: string) => new GitHostError(reason, message);

/**
 * Where hosts send browsers back to. The state works once, for the person who started and nobody else:
 * otherwise somebody could be made to work with another's account.
 */
export function registerGitCallback(
  app: FastifyInstance,
  deps: Deps,
  keys: SessionKeys,
  git: GitAccounts,
): void {
  const { db, clock, config } = deps;
  const redirectUri = callbackUrlOf(config);

  app.get(CALLBACK_PATH, async (request, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const callback = new URL(request.url, config.YOKE_PUBLIC_URL).searchParams;
    const state = callback.get('state') ?? '';
    const connect = state === '' ? undefined : await claimGitConnect(db, state);
    if (!connect) return reply.redirect(resultPath('/', { connect: 'failed', reason: 'expired' }));
    let page = '/';
    try {
      const { ctx, slug } = await returning(request, connect);
      page = `/o/${slug}/settings/git`;
      await finish(request, ctx, connect, { callback, state });
      return await reply.redirect(resultPath(page, { connect: 'success' }));
    } catch (error) {
      const reason: GitProblem = error instanceof GitHostError ? error.problem : 'unexpected';
      if (error instanceof GitHostError) {
        request.log.warn({ reason, problem: error.message }, 'a git account could not be connected');
      } else request.log.error({ err: error }, 'a git account could not be connected');
      const denied = reason === 'access_denied';
      const { organizationId, userId, host } = connect;
      await auditUserAction(db, clock, {
        organizationId,
        userId,
        action: 'git_account.connect',
        target: { type: 'git_account', id: null },
        outcome: denied ? 'denied' : 'failed',
        detail: { host, auth: 'app', reason },
      });
      return reply.redirect(resultPath(page, { connect: denied ? 'denied' : 'failed', reason }));
    }
  });

  /** The person in the browser, when it is the one who started. */
  async function returning(
    request: FastifyRequest,
    { userId, organizationId }: GitConnect,
  ): Promise<{ ctx: TenantContext; slug: string }> {
    const token = request.cookies[SESSION_COOKIE];
    const webSession =
      token === undefined ? undefined : await findWebSession(db, { token, now: clock.now() });
    if (webSession?.user.id !== userId) {
      throw failed('wrong_user', 'somebody else came back than the one who started');
    }
    const organizations = await listUserOrganizations(db, userId);
    const organization = organizations.find(({ id }) => id === organizationId);
    if (!organization) throw failed('not_allowed', 'the user left the organization');
    return { ctx: { organizationId, userId, role: organization.role }, slug: organization.slug };
  }

  /** The App of a started connection, when it and the person may still be used. */
  async function ready(trx: Trx, ctx: TenantContext, { host, clientId }: GitConnect): Promise<GitHostApp> {
    const settings = await loadSettings(trx, ctx, config, { userId: ctx.userId });
    if (!can(ctx.role, 'git_account.manage_own') || gitDenial(settings, { host, auth: 'app' })) {
      throw failed('not_allowed', 'the user may not connect this host any more');
    }
    const known = await git.app(trx, ctx, host, {
      purpose: 'git_connect',
      userId: ctx.userId,
      context: { host },
    });
    if (known?.clientId !== clientId) throw failed('not_allowed', 'the App changed meanwhile');
    return known;
  }

  async function finish(
    request: FastifyRequest,
    ctx: TenantContext,
    connect: GitConnect,
    { callback, state }: { callback: URLSearchParams; state: string },
  ): Promise<void> {
    if (connect.expiresAt <= clock.now()) throw failed('expired', 'connecting took too long');
    const known = await withTenant(db, ctx, (trx) => ready(trx, ctx, connect));
    const host = git.host(connect.host);
    const verifier = gitConnectVerifier(keys, state);
    const grant = await host.redeem(known, { callback, redirectUri, state, verifier, now: clock.now() });
    try {
      const user = await host.viewer(grant.accessToken);
      // They may have lost their rights while the host was asked, so everything is checked again.
      const role = await getMembershipRole(db, ctx);
      const left = () => failed('not_allowed', 'the user left the organization');
      if (role === undefined) throw left();
      const current = { ...ctx, role };
      await withTenant(db, current, async (trx) => {
        if (!(await holdMembership(trx, current))) throw left();
        await ready(trx, current, connect);
        await storeAccount({ trx, ctx: current, now: clock.now() }, deps, git, {
          host: connect.host,
          auth: 'app',
          user,
          value: JSON.stringify(grant),
          expiresAt: grant.refreshExpiresAt === undefined ? null : new Date(grant.refreshExpiresAt),
        });
      });
    } catch (error) {
      // Nobody would ever use this token.
      await host.endGrant(known, grant.accessToken).catch((problem: unknown) => {
        request.log.warn({ problem: String(problem) }, 'an unused token could not be revoked');
      });
      throw error;
    }
  }
}

const resultPath = (page: string, { connect, reason }: GitConnectResult): string =>
  `${page}?${new URLSearchParams({ connect, ...(reason !== undefined && { reason }) }).toString()}`;
