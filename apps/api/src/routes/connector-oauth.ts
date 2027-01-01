import {
  type ConnectorOAuthStart,
  type ConnectorSignInProblem,
  type ConnectorSignInResult,
  PutConnectorOAuth,
  waitsAtPort,
} from '@yoke/contracts';
import {
  addConnectorCredential,
  claimConnectorSignIn,
  type Connector,
  type ConnectorOAuth,
  type ConnectorOAuthClient,
  type ConnectorSignIn,
  createConnectorSignIn,
  credentialHolder,
  findWebSession,
  forgetRegisteredClient,
  getConnector,
  getConnectorCredential,
  getConnectorOAuth,
  getMembershipRole,
  holdMembership,
  listConnectorGrants,
  listUserOrganizations,
  lockConnector,
  markSignInRequired,
  putConnectorOAuth,
  removeConnectorHarnessSignIns,
  revokeConnectorCredential,
  type TenantContext,
  type Trx,
  withTenant,
} from '@yoke/db';
import { can } from '@yoke/domain';
import {
  authorizationUrl,
  discover,
  OAuthError,
  type OAuthGrant,
  oauthOptions,
  openClient,
  type OpenedClient,
  type ProtectedResource,
  redeemCode,
  type RegisteredClient,
  registerClient,
  revokeGrant,
} from '@yoke/oauth';
import { SecretUnavailableError } from '@yoke/secrets';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { appendUserAction, auditUserAction } from '../audit.ts';
import { SESSION_COOKIE, signedIn } from '../auth/authenticate.ts';
import { connectorSignInVerifier, type SessionKeys } from '../auth/keys.ts';
import { endGrants, type EndingGrant, takeGrants } from '../connector-oauth.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError } from '../http/errors.ts';
import { runInTenant, stayMember, type TenantCall } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { audit, credentialTarget, detailOf, manageableConnector } from './connectors.ts';

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config' | 'secrets'>;

/** Enough to sign in somewhere, with a second factor. */
const SIGN_IN_MS = 10 * 60_000;
/** Discovery can take several requests. A person waits for it. */
const START_MS = 20_000;
const CALLBACK_MS = 15_000;

const CALLBACK_PATH = '/oauth/connectors/callback';
const redirectUriOf = ({ YOKE_PUBLIC_URL }: Deps['config']): string =>
  new URL(CALLBACK_PATH, YOKE_PUBLIC_URL).href;

const failedToStart = (reason: ConnectorSignInProblem, message: string): ApiError =>
  new ApiError('connector_sign_in_failed', message, { details: { reason } });

function requireOAuth(connector: Connector): string {
  if (connector.auth === 'oauth' && connector.url !== null) return connector.url;
  throw new ApiError('validation_failed', 'this connector is not signed in to with OAuth');
}

/** The same for one that the gateway connects to. */
function requireGateway(connector: Connector): string {
  if (connector.harnesses === null) return requireOAuth(connector);
  throw new ApiError('validation_failed', 'the harness signs in to this connector, and not the platform');
}

/**
 * Signing in to connectors, by people in their browsers. Takes no `Idempotency-Key`: a start makes a
 * new address each time, and the record of the settings would hold a hash of the client secret.
 */
export function registerConnectorOAuthRoutes(app: FastifyInstance, deps: Deps, keys: SessionKeys): void {
  const { config, secrets } = deps;

  app.put('/connectors/:connectorId/oauth', async (request, reply) => {
    const { ctx, ending, detail } = await runInTenant(deps, request, reply, async (call) => {
      const { trx, now } = call;
      await stayMember(call);
      const connector = await manageableConnector(call);
      requireOAuth(connector);
      const input = parse(PutConnectorOAuth, request.body);
      const forHarness = connector.harnesses !== null;
      const needsPort = connector.harnesses?.some(waitsAtPort) ?? false;
      const hasPort = input.client?.callbackPort !== undefined;
      if (input.client && (hasPort ? !forHarness : needsPort)) {
        const why = forHarness
          ? 'required for a connector of this harness'
          : 'only for a connector of a harness';
        throw new ApiError('validation_failed', `the callback port is ${why}`, {
          details: { fields: [{ path: 'client.callbackPort', message: why }] },
        });
      }
      const before = await getConnectorOAuth(trx, call.ctx, connector.id);
      const client = await clientFrom(call, connector, before?.client ?? null, input.client);
      const kept = client?.clientId === before?.client?.clientId && client?.source === before?.client?.source;
      let signIns: EndingGrant[] = [];
      if (before && !kept) {
        signIns = await endAll(call, connector.id);
        if (before.client?.secretId) await secrets.revoke(trx, call.ctx, before.client.secretId);
      }
      // What a harness keeps of a sign-in belongs to the client, also where it registered that one itself.
      const ofHarness =
        forHarness && !kept
          ? await removeConnectorHarnessSignIns(trx, call.ctx, { connectorId: connector.id })
          : [];
      for (const secretId of ofHarness) await secrets.revoke(trx, call.ctx, secretId);
      await putConnectorOAuth(trx, call.ctx, {
        connectorId: connector.id,
        value: {
          scopes: input.scopes,
          // A client belongs to one server. A new one finds out which at its first sign-in.
          server: kept ? (before?.server ?? null) : null,
          resource: kept ? (before?.resource ?? null) : null,
          client,
        },
        now,
      });
      await audit(call, 'configure_oauth', connector.id, {
        clientId: client?.clientId ?? null,
        source: client?.source ?? null,
        scopes: input.scopes,
        signInsEnded: signIns.length + ofHarness.length,
      });
      return { ctx: call.ctx, ending: signIns, detail: await detailOf(call, connector.id) };
    });
    await endGrants(deps, ctx, ending, request.log);
    return detail;
  });

  /** What an admin entered, with its secret stored. Null means to register automatically. */
  async function clientFrom(
    { trx, ctx }: TenantCall,
    connector: Connector,
    before: ConnectorOAuthClient | null,
    input: PutConnectorOAuth['client'],
  ): Promise<ConnectorOAuthClient | null> {
    if (input === null) return before?.source === 'registered' ? before : null;
    const same = before?.source === 'entered' && before.clientId === input.clientId ? before : null;
    let secretId = same?.secretId ?? null;
    if (input.clientSecret !== undefined) {
      if (secretId === null) {
        const name = `${connector.name} client`;
        secretId = await secrets.put(trx, ctx, {
          kind: 'connector.oauth_client',
          name,
          value: input.clientSecret,
        });
      } else await secrets.rotate(trx, ctx, secretId, input.clientSecret);
    }
    const { clientId, callbackPort = null } = input;
    return { source: 'entered', clientId, secretId, authMethod: null, secretExpiresAt: null, callbackPort };
  }

  /** Ends every sign-in to a connector here, and returns them to end them at the server. */
  async function endAll({ trx, ctx, now }: TenantCall, connectorId: string): Promise<EndingGrant[]> {
    const grants = await listConnectorGrants(trx, ctx, { connectorId });
    const ending = await takeGrants(deps, trx, ctx, grants);
    for (const { credentialId, secretId } of grants) {
      await revokeConnectorCredential(trx, ctx, { credentialId, now });
      await secrets.revoke(trx, ctx, secretId);
    }
    return ending;
  }

  // No transaction stays open while other servers are asked.
  app.post('/connectors/:connectorId/oauth/start', async (request, reply) => {
    signedIn(request);
    const { url, stored } = await runInTenant(deps, request, reply, async (call) => {
      const { connector } = await credentialTarget(call);
      return {
        url: requireGateway(connector),
        stored: await getConnectorOAuth(call.trx, call.ctx, connector.id),
      };
    });
    const found = await findClient(url, stored).catch((error: unknown) => {
      if (!(error instanceof OAuthError)) throw error;
      request.log.warn({ problem: error.message }, 'a sign-in to a connector could not start');
      throw failedToStart(error.failure, `the sign-in cannot start: ${error.message}`);
    });
    return runInTenant(deps, request, reply, async (call) => {
      const { trx, ctx, now } = call;
      await stayMember(call);
      const { connector, holder } = await credentialTarget(call);
      requireGateway(connector);
      const clientId = await storeClient(call, connector, found, stored);
      const { server, resource, scopes } = found.resource;
      const expiresAt = new Date(now.getTime() + SIGN_IN_MS);
      const signIn = { connectorId: connector.id, shared: holder === null, issuer: server.issuer, clientId };
      const state = await createConnectorSignIn(trx, ctx, { ...signIn, expiresAt, now });
      await audit(call, 'start_sign_in', connector.id, { shared: holder === null, issuer: server.issuer });
      const wanted = stored?.scopes ?? [];
      return {
        authorizationUrl: authorizationUrl(server, {
          clientId,
          redirectUri: redirectUriOf(config),
          scopes: wanted.length > 0 ? wanted : scopes,
          resource,
          state,
          verifier: connectorSignInVerifier(keys, state),
        }),
        expiresAt: expiresAt.toISOString(),
      } satisfies ConnectorOAuthStart;
    });
  });

  interface Found {
    resource: ProtectedResource;
    /** Set when the platform registered itself just now. */
    registered: RegisteredClient | null;
  }

  /** Asks the connector how to sign in, and registers with its server unless there is a client. */
  async function findClient(url: string, stored: ConnectorOAuth | undefined): Promise<Found> {
    const options = oauthOptions({
      allowPrivate: config.YOKE_ALLOW_PRIVATE_CONNECTORS,
      deadlineMs: START_MS,
    });
    const resource = await discover(url, options);
    const { server, scopes } = resource;
    if (isUsable(stored, server.issuer, deps.clock.now())) return { resource, registered: null };
    if (stored?.client?.source === 'entered') {
      throw new OAuthError(
        'issuer_mismatch',
        'the connector names another sign-in server than before, for which the client ID is not meant',
      );
    }
    if (server.registrationEndpoint === null) {
      throw failedToStart(
        'client_required',
        'the sign-in server does not let the platform register itself; an admin has to enter a client ID',
      );
    }
    const wanted = stored && stored.scopes.length > 0 ? stored.scopes : scopes;
    const client = { redirectUri: redirectUriOf(config), scopes: wanted, clientUri: config.YOKE_PUBLIC_URL };
    const registered = await registerClient(server, client, options).catch((error: unknown) => {
      // It has an address for registering, and takes only clients it knows.
      if (error instanceof OAuthError && error.failure === 'refused') {
        throw failedToStart(
          'client_required',
          'the sign-in server refused to register the platform; an admin has to enter a client ID',
        );
      }
      throw error;
    });
    return { resource, registered };
  }

  /** Keeps what was found out and returns the client ID to use. The connector is locked. */
  async function storeClient(
    { trx, ctx, now }: TenantCall,
    connector: Connector,
    { resource: { server, resource }, registered }: Found,
    asked: ConnectorOAuth | undefined,
  ): Promise<string> {
    const current = await getConnectorOAuth(trx, ctx, connector.id);
    let client = current?.client ?? null;
    if (registered && !isUsable(current, server.issuer, now)) {
      if (client?.secretId) await secrets.revoke(trx, ctx, client.secretId);
      const { clientId, clientSecret, authMethod, secretExpiresAt } = registered;
      const secretId =
        clientSecret === null
          ? null
          : await secrets.put(trx, ctx, {
              kind: 'connector.oauth_client',
              name: `${connector.name} client`,
              value: clientSecret,
            });
      const callbackPort = null;
      client = { source: 'registered', clientId, secretId, authMethod, secretExpiresAt, callbackPort };
    } else if (client === null || (!registered && client.clientId !== asked?.client?.clientId)) {
      throw new ApiError('conflict', 'the settings of the connector changed meanwhile, please try again');
    }
    await putConnectorOAuth(trx, ctx, {
      connectorId: connector.id,
      value: { scopes: current?.scopes ?? [], server: { ...server }, resource, client },
      now,
    });
    return client.clientId;
  }
}

/** Whether the stored client can be used with this server. One that was never used fits every server. */
function isUsable(stored: ConnectorOAuth | undefined, issuer: string, now: Date): boolean {
  if (!stored?.client) return false;
  const { secretExpiresAt } = stored.client;
  if (secretExpiresAt !== null && secretExpiresAt <= now) return false;
  return stored.server === null ? stored.client.source === 'entered' : stored.server['issuer'] === issuer;
}

/** A sign-in that did not work. Its reason is all that the browser is told. */
class SignInFailedError extends Error {
  override readonly name = 'SignInFailedError';
  readonly reason: ConnectorSignInProblem;
  constructor(reason: ConnectorSignInProblem, message: string) {
    super(message);
    this.reason = reason;
  }
}

/** Everything about a started sign-in that has to be true still when the browser comes back. */
interface Ready {
  connector: Connector;
  holder: string | null;
  opened: OpenedClient;
}

/**
 * Where authorization servers send browsers back to. The state says for what, and works once, for the
 * person who started and nobody else: otherwise somebody could be made to use another's account.
 */
export function registerConnectorOAuthCallback(app: FastifyInstance, deps: Deps, keys: SessionKeys): void {
  const { db, clock, config, secrets } = deps;

  app.get(CALLBACK_PATH, async (request, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const callback = new URL(request.url, config.YOKE_PUBLIC_URL).searchParams;
    const state = callback.get('state') ?? '';
    const signIn = state === '' ? undefined : await claimConnectorSignIn(db, state);
    if (!signIn) return reply.redirect(resultPath('/', { signIn: 'failed', reason: 'expired' }));
    let page = '/';
    try {
      const { ctx, slug } = await returning(request, signIn);
      page = `/o/${slug}/settings/connectors/${signIn.connectorId}`;
      await finish(request, ctx, signIn, { callback, state });
      return await reply.redirect(resultPath(page, { signIn: 'success' }));
    } catch (error) {
      const reason =
        error instanceof SignInFailedError
          ? error.reason
          : error instanceof OAuthError
            ? error.failure
            : 'unexpected';
      if (reason === 'unexpected') request.log.error({ err: error }, 'a sign-in to a connector failed');
      else request.log.warn({ reason, problem: (error as Error).message }, 'a sign-in to a connector failed');
      await auditUserAction(db, clock, {
        organizationId: signIn.organizationId,
        userId: signIn.userId,
        action: 'connector.sign_in',
        target: { type: 'connector', id: signIn.connectorId },
        outcome: reason === 'access_denied' ? 'denied' : 'failed',
        detail: { shared: signIn.shared, issuer: signIn.issuer, reason },
      });
      const outcome = reason === 'access_denied' ? 'denied' : 'failed';
      return reply.redirect(resultPath(page, { signIn: outcome, reason }));
    }
  });

  /** The person in the browser, when it is the one who started. */
  async function returning(
    request: FastifyRequest,
    signIn: ConnectorSignIn,
  ): Promise<{ ctx: TenantContext; slug: string }> {
    const token = request.cookies[SESSION_COOKIE];
    const webSession =
      token === undefined ? undefined : await findWebSession(db, { token, now: clock.now() });
    if (webSession?.user.id !== signIn.userId) {
      throw new SignInFailedError('wrong_user', 'somebody else came back than the one who started');
    }
    const organizations = await listUserOrganizations(db, signIn.userId);
    const organization = organizations.find(({ id }) => id === signIn.organizationId);
    if (!organization) throw new SignInFailedError('not_allowed', 'the user left the organization');
    const { id: organizationId, slug, role } = organization;
    return { ctx: { organizationId, userId: signIn.userId, role }, slug };
  }

  async function finish(
    request: FastifyRequest,
    ctx: TenantContext,
    signIn: ConnectorSignIn,
    { callback, state }: { callback: URLSearchParams; state: string },
  ): Promise<void> {
    if (signIn.expiresAt <= clock.now()) throw new SignInFailedError('expired', 'the sign-in took too long');
    const { opened } = await withTenant(db, ctx, async (trx) =>
      ready(trx, ctx, signIn, await getConnector(trx, ctx, signIn.connectorId)),
    );
    const options = oauthOptions({
      allowPrivate: config.YOKE_ALLOW_PRIVATE_CONNECTORS,
      deadlineMs: CALLBACK_MS,
    });
    const grant = await redeemCode(
      { ...opened, now: clock.now() },
      { callback, state, verifier: connectorSignInVerifier(keys, state), redirectUri: redirectUriOf(config) },
      options,
    ).catch(async (error: unknown) => {
      if (error instanceof OAuthError && error.failure === 'client_refused') await forgetClient(ctx, signIn);
      throw error;
    });
    try {
      await store(ctx, signIn, grant);
    } catch (error) {
      // Nobody would ever use these tokens.
      await revokeGrant(opened, grant, options).catch((problem: unknown) => {
        request.log.warn({ problem: String(problem) }, 'unused tokens could not be revoked');
      });
      throw error;
    }
  }

  /** The server lost a client that the platform registered. The next sign-in registers again. */
  const forgetClient = (ctx: TenantContext, { connectorId, clientId }: ConnectorSignIn) =>
    withTenant(db, ctx, async (trx) => {
      const secretId = await forgetRegisteredClient(trx, ctx, { connectorId, clientId });
      if (secretId !== null) await secrets.revoke(trx, ctx, secretId);
    });

  async function ready(
    trx: Trx,
    ctx: TenantContext,
    signIn: ConnectorSignIn,
    connector: Connector | undefined,
  ): Promise<Ready> {
    const changed = () => new SignInFailedError('not_allowed', 'the connector or its settings changed');
    if (connector?.auth !== 'oauth') throw changed();
    if (connector.ownerUserId !== null && connector.ownerUserId !== ctx.userId) throw changed();
    const holder = credentialHolder(connector, ctx.userId);
    if ((holder === null) !== signIn.shared) throw changed();
    if (!can(ctx.role, holder === null ? 'connector.manage_shared' : 'connector.manage_own')) {
      throw new SignInFailedError('not_allowed', 'the role of the user does not allow it any more');
    }
    const oauth = await getConnectorOAuth(trx, ctx, connector.id);
    const use = {
      purpose: 'connector_sign_in',
      userId: ctx.userId,
      context: { connectorId: connector.id },
    };
    try {
      const opened = oauth && (await openClient(secrets, trx, ctx, oauth, use));
      if (opened?.server.issuer !== signIn.issuer || opened.client.clientId !== signIn.clientId) {
        throw changed();
      }
      return { connector, holder, opened };
    } catch (error) {
      if (!(error instanceof SecretUnavailableError)) throw error;
      throw new SignInFailedError('client_refused', 'the client secret cannot be read any more');
    }
  }

  /** The person may have lost their rights while the server was asked, so everything is checked again. */
  async function store(before: TenantContext, signIn: ConnectorSignIn, grant: OAuthGrant): Promise<void> {
    const role = await getMembershipRole(db, before);
    const left = () => new SignInFailedError('not_allowed', 'the user left the organization');
    if (role === undefined) throw left();
    const ctx = { ...before, role };
    await withTenant(db, ctx, async (trx) => {
      if (!(await holdMembership(trx, ctx))) throw left();
      const now = clock.now();
      const locked = await lockConnector(trx, ctx, signIn.connectorId);
      const { connector, holder } = await ready(trx, ctx, signIn, locked);
      const { id: connectorId, name } = connector;
      const value = JSON.stringify(grant);
      const stored = await getConnectorCredential(trx, ctx, { connectorId, holder });
      if (stored) {
        await secrets.rotate(trx, ctx, stored.secretId, value);
        await markSignInRequired(trx, ctx, { credentialId: stored.id, at: null });
      } else {
        const secretId = await secrets.put(trx, ctx, {
          kind: 'connector.oauth_grant',
          name,
          value,
          ...(holder !== null && { ownerUserId: holder }),
        });
        await addConnectorCredential(trx, ctx, { connectorId, holder, secretId, now });
      }
      await appendUserAction(
        trx,
        {
          ...ctx,
          action: 'connector.sign_in',
          target: { type: 'connector', id: connectorId },
          detail: {
            shared: signIn.shared,
            issuer: signIn.issuer,
            scopes: grant.scopes,
            renewable: grant.refreshToken !== null,
          },
        },
        now,
      );
    });
  }
}

const resultPath = (page: string, { signIn, reason }: ConnectorSignInResult): string =>
  `${page}?${new URLSearchParams({ signIn, ...(reason !== undefined && { reason }) }).toString()}`;
