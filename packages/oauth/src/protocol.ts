import { createHash } from 'node:crypto';
import * as oauth from 'oauth4webapi';
import { type AuthorizationServer, type OAuthOptions, requestOptions } from './discovery.ts';
import { isInvalidClient, isInvalidGrant, OAuthError, toOAuthError } from './errors.ts';
import type { OAuthGrant } from './grant.ts';

/** What the platform is to an authorization server. */
export interface OAuthClient {
  clientId: string;
  /** Null for a public client. */
  clientSecret: string | null;
  /** How the secret is sent. Null: nobody knows, so each way that the server offers is tried. */
  authMethod: string | null;
}

export interface RegisteredClient extends OAuthClient {
  /** Null when the secret does not expire, or when there is none. */
  secretExpiresAt: Date | null;
}

const serverOf = (server: AuthorizationServer): oauth.AuthorizationServer => ({
  issuer: server.issuer,
  authorization_endpoint: server.authorizationEndpoint,
  token_endpoint: server.tokenEndpoint,
  ...(server.revocationEndpoint !== null && { revocation_endpoint: server.revocationEndpoint }),
  ...(server.registrationEndpoint !== null && { registration_endpoint: server.registrationEndpoint }),
  authorization_response_iss_parameter_supported: server.namesIssuer,
});

/**
 * The credentials as RFC 6749 wants them, form-encoded. The library also encodes `-`, `_` and `.`, which
 * no rule asks for and which breaks with servers that do not decode: most client IDs have one of them.
 */
const basic =
  (clientSecret: string): oauth.ClientAuth =>
  (_server, { client_id: clientId }, _body, headers) => {
    const encoded = (text: string) => new URLSearchParams({ '': text }).toString().slice(1);
    const pair = `${encoded(clientId)}:${encoded(clientSecret)}`;
    headers.set('authorization', `Basic ${Buffer.from(pair).toString('base64')}`);
  };

/** The ways to prove who the client is, in the order in which they are tried. */
function authentications(
  { tokenAuthMethods }: AuthorizationServer,
  { clientSecret, authMethod }: OAuthClient,
): [oauth.ClientAuth, ...oauth.ClientAuth[]] {
  if (clientSecret === null) return [oauth.None()];
  const post = oauth.ClientSecretPost(clientSecret);
  const header = basic(clientSecret);
  if (authMethod !== null) return [authMethod === 'client_secret_post' ? post : header];
  // Without a word about it `client_secret_basic` applies, but some servers only forget to say so.
  if (tokenAuthMethods === null) return [header, post];
  if (!tokenAuthMethods.includes('client_secret_basic')) return [post];
  // In the body there is no encoding to disagree about.
  return tokenAuthMethods.includes('client_secret_post') ? [post, header] : [header];
}

/**
 * Runs an exchange as the client. When the server does not believe the secret, it has not looked at the code
 * or the token yet, so they can be sent again, once, with the other way to prove it. After any other answer
 * they may be used up, and are not sent again.
 */
async function asClient<T>(
  server: AuthorizationServer,
  client: OAuthClient,
  exchange: (authentication: oauth.ClientAuth) => Promise<T>,
): Promise<T> {
  const [first, second] = authentications(server, client);
  try {
    return await exchange(first);
  } catch (refusal) {
    if (!isInvalidClient(refusal) || second === undefined) throw toOAuthError(refusal);
    return await exchange(second).catch((problem: unknown) => {
      const error = toOAuthError(problem);
      // Some servers call a wrong secret a bad request when it comes the other way. The first answer says more.
      // But one that judges the code or the token has accepted the client.
      throw error.failure === 'refused' && !isInvalidGrant(problem) ? toOAuthError(refusal) : error;
    });
  }
}

/** Registers the platform with a server that lets anybody do that (RFC 7591). */
export async function registerClient(
  server: AuthorizationServer,
  input: { redirectUri: string; scopes: readonly string[]; clientUri: string },
  options: OAuthOptions,
): Promise<RegisteredClient> {
  const offered = server.tokenAuthMethods;
  // Without a secret there is none to lose. PKCE protects the code either way.
  const method =
    ['none', 'client_secret_basic', 'client_secret_post'].find((name) => offered?.includes(name)) ??
    'client_secret_basic';
  try {
    const response = await oauth.dynamicClientRegistrationRequest(
      serverOf(server),
      {
        client_name: 'Yoke Plane',
        client_uri: input.clientUri,
        redirect_uris: [input.redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: method,
        ...(input.scopes.length > 0 && { scope: input.scopes.join(' ') }),
      },
      requestOptions(options),
    );
    const client = await oauth.processDynamicClientRegistrationResponse(await asRegistered(response));
    const { client_secret: value, client_secret_expires_at: expires } = client;
    const secret = typeof value === 'string' ? value : null;
    // The server may choose another method than the one that was asked for.
    const chosen = client['token_endpoint_auth_method'];
    const authMethod = typeof chosen === 'string' ? chosen : method;
    return {
      clientId: client.client_id,
      clientSecret: authMethod === 'none' ? null : secret,
      authMethod,
      secretExpiresAt:
        secret !== null && typeof expires === 'number' && expires > 0 ? new Date(expires * 1000) : null,
    };
  } catch (error) {
    throw toOAuthError(error);
  }
}

/**
 * What real servers answer, in the form the specification asks for. RFC 7591 wants 201 for a new client,
 * and some send 200. One that registers only clients it knows refuses with a body that is no OAuth
 * error, which would otherwise read like a server that is broken.
 */
async function asRegistered(response: Response): Promise<Response> {
  if (response.status === 200) {
    return new Response(response.body, { status: 201, headers: response.headers });
  }
  if (response.status >= 400 && response.status < 500 && response.status !== 429) {
    const body: unknown = await response
      .clone()
      .json()
      .catch(() => undefined);
    const named = typeof body === 'object' && body !== null && 'error' in body;
    if (!named) throw new OAuthError('refused', 'the sign-in server refused to register the platform');
  }
  return response;
}

const challengeOf = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

/** Where to send the browser. */
export function authorizationUrl(
  server: AuthorizationServer,
  input: {
    clientId: string;
    redirectUri: string;
    scopes: readonly string[];
    /** Null for a server that knows no resources. */
    resource: string | null;
    state: string;
    verifier: string;
  },
): string {
  const url = new URL(server.authorizationEndpoint);
  const parameters = {
    response_type: 'code',
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    state: input.state,
    code_challenge: challengeOf(input.verifier),
    code_challenge_method: 'S256',
    ...(input.resource !== null && { resource: input.resource }),
    ...(input.scopes.length > 0 && { scope: input.scopes.join(' ') }),
  };
  for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
  return url.href;
}

interface TokenContext {
  server: AuthorizationServer;
  client: OAuthClient;
  /** Null for a server that knows no resources. */
  resource: string | null;
  now: Date;
}

const aboutResource = (resource: string | null) =>
  resource === null ? {} : { additionalParameters: { resource } };

/** Turns the browser's return into a grant. Checks the state and, when it is given, the issuer. */
export async function redeemCode(
  { server, client, resource, now }: TokenContext,
  input: { callback: URLSearchParams; state: string; verifier: string; redirectUri: string },
  options: OAuthOptions,
): Promise<OAuthGrant> {
  const as = serverOf(server);
  const self = { client_id: client.clientId };
  let parameters: URLSearchParams;
  try {
    parameters = oauth.validateAuthResponse(as, self, input.callback, input.state);
  } catch (error) {
    if (error instanceof oauth.AuthorizationResponseError) {
      throw error.error === 'access_denied'
        ? new OAuthError('access_denied', 'the sign-in was cancelled')
        : new OAuthError('refused', 'the sign-in server refused the request');
    }
    if (error instanceof oauth.OperationProcessingError) {
      throw new OAuthError('issuer_mismatch', 'the answer does not belong to this sign-in');
    }
    throw error;
  }
  return asClient(server, client, async (authentication) => {
    const response = await oauth.authorizationCodeGrantRequest(
      as,
      self,
      authentication,
      parameters,
      input.redirectUri,
      input.verifier,
      { ...requestOptions(options), ...aboutResource(resource) },
    );
    return toGrant(server, client, now, await oauth.processAuthorizationCodeResponse(as, self, response));
  });
}

/** A new access token. The old refresh token stays when the server does not send another. */
export async function refreshGrant(
  { server, client, resource, now }: TokenContext,
  grant: OAuthGrant,
  options: OAuthOptions,
): Promise<OAuthGrant> {
  if (grant.refreshToken === null) throw new OAuthError('refused', 'the sign-in cannot be renewed');
  if (grant.issuer !== server.issuer || grant.clientId !== client.clientId) {
    throw new OAuthError('refused', 'the sign-in belongs to an earlier configuration');
  }
  const as = serverOf(server);
  const self = { client_id: client.clientId };
  const { refreshToken } = grant;
  return asClient(server, client, async (authentication) => {
    const response = await oauth.refreshTokenGrantRequest(as, self, authentication, refreshToken, {
      ...requestOptions(options),
      ...aboutResource(resource),
    });
    return toGrant(server, client, now, await oauth.processRefreshTokenResponse(as, self, response), grant);
  });
}

/** Ends the tokens at the server (RFC 7009). False when it offers no way to do that. */
export async function revokeGrant(
  { server, client }: Pick<TokenContext, 'server' | 'client'>,
  grant: OAuthGrant,
  options: OAuthOptions,
): Promise<boolean> {
  if (server.revocationEndpoint === null) return false;
  // Another client cannot end them, and another server must not see them.
  if (grant.issuer !== server.issuer || grant.clientId !== client.clientId) return false;
  const as = serverOf(server);
  const self = { client_id: grant.clientId };
  // The refresh token first: most servers end the access token with it.
  const tokens = [
    ['refresh_token', grant.refreshToken],
    ['access_token', grant.accessToken],
  ] as const;
  for (const [hint, token] of tokens) {
    if (token === null) continue;
    await asClient(server, client, async (authentication) => {
      const response = await oauth.revocationRequest(as, self, authentication, token, {
        ...requestOptions(options),
        additionalParameters: { token_type_hint: hint },
      });
      await oauth.processRevocationResponse(response);
    });
  }
  return true;
}

function toGrant(
  server: AuthorizationServer,
  client: OAuthClient,
  now: Date,
  answer: oauth.TokenEndpointResponse,
  before?: OAuthGrant,
): OAuthGrant {
  // The library writes the type in lower case. A token of another type cannot be sent as a bearer.
  if (answer.token_type !== 'bearer') {
    throw new OAuthError('not_supported', 'the sign-in server issues a kind of token that is not supported');
  }
  // No standard has this, but several servers do.
  const refreshSeconds = Number(answer['refresh_token_expires_in'] ?? 0);
  return {
    v: 1,
    issuer: server.issuer,
    clientId: client.clientId,
    accessToken: answer.access_token,
    refreshToken: answer.refresh_token ?? before?.refreshToken ?? null,
    expiresAt:
      answer.expires_in === undefined
        ? null
        : new Date(now.getTime() + answer.expires_in * 1000).toISOString(),
    ...(refreshSeconds > 0 && {
      refreshExpiresAt: new Date(now.getTime() + refreshSeconds * 1000).toISOString(),
    }),
    scopes: answer.scope?.split(' ').filter((word) => word !== '') ?? before?.scopes ?? [],
  };
}
