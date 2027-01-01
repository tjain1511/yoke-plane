import type { OutboundFetch } from '@yoke/config/outbound';
import * as oauth from 'oauth4webapi';
import { z } from 'zod';
import { OAuthError, toOAuthError } from './errors.ts';

export interface OAuthOptions {
  /** Has to limit time, size and addresses: every address here is chosen by somebody else. */
  fetch: OutboundFetch;
  /** Accepts http:// addresses. For development. */
  allowInsecure: boolean;
}

/** What is kept about an authorization server. */
export const AuthorizationServer = z.object({
  issuer: z.string(),
  authorizationEndpoint: z.string(),
  tokenEndpoint: z.string(),
  registrationEndpoint: z.string().nullable(),
  revocationEndpoint: z.string().nullable(),
  /** Null when the server does not say, which means `client_secret_basic`. */
  tokenAuthMethods: z.array(z.string()).nullable(),
  /** Its answers name the issuer (RFC 9207), so one that does not is refused. */
  namesIssuer: z.boolean(),
});
export type AuthorizationServer = z.infer<typeof AuthorizationServer>;

export interface ProtectedResource {
  /** What tokens are asked for (RFC 8707). */
  resource: string;
  /** What the resource says it needs. Empty when it says nothing. */
  scopes: string[];
  server: AuthorizationServer;
}

const ResourceMetadata = z.object({
  resource: z.url(),
  authorization_servers: z.array(z.url()).min(1),
  scopes_supported: z.array(z.string()).optional(),
});

export const requestOptions = ({ fetch, allowInsecure }: OAuthOptions) => ({
  [oauth.customFetch]: (url: string, init: { method: string; headers: Record<string, string> }) =>
    fetch(url, init),
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- Marked so to stand out. Development only.
  [oauth.allowInsecureRequests]: allowInsecure,
});

/** Inserts the well-known name in front of the path, as RFC 8414 and RFC 9728 want it. */
const wellKnown = (url: URL, name: string): URL =>
  new URL(`/.well-known/${name}${url.pathname.replace(/\/$/, '')}`, url.origin);

/** Finds out how to sign in to an MCP server: RFC 9728, then RFC 8414 or OpenID Connect Discovery. */
export async function discover(address: string, options: OAuthOptions): Promise<ProtectedResource> {
  const url = new URL(address);
  const { metadata, scopes } = await resourceMetadata(url, options);
  const [issuer] = metadata.authorization_servers;
  if (issuer === undefined) throw new Error('unreachable: the schema wants one');
  return {
    resource: metadata.resource,
    scopes: scopes ?? metadata.scopes_supported ?? [],
    server: await authorizationServer(new URL(issuer), options),
  };
}

async function resourceMetadata(url: URL, options: OAuthOptions) {
  const challenge = await askWithoutToken(url, options);
  const candidates = challenge.metadataUrl
    ? [challenge.metadataUrl]
    : [
        wellKnown(url, 'oauth-protected-resource'),
        new URL('/.well-known/oauth-protected-resource', url.origin),
      ];
  for (const candidate of candidates) {
    const response = await get(candidate, options, 'the connector');
    if (response.status !== 200) continue;
    const metadata = ResourceMetadata.safeParse(await json(response));
    if (!metadata.success) break;
    // Otherwise a server could collect tokens that are meant for another one.
    if (!covers(metadata.data.resource, url)) {
      throw new OAuthError('issuer_mismatch', 'the connector describes another address than its own');
    }
    return { metadata: metadata.data, scopes: challenge.scopes };
  }
  throw new OAuthError('not_supported', 'the connector does not say how to sign in (RFC 9728)');
}

/** Whether `resource` is the address itself or a part of the same server above it. */
function covers(resource: string, url: URL): boolean {
  const { origin, pathname } = new URL(resource);
  const path = pathname.replace(/\/$/, '');
  return origin === url.origin && (url.pathname === path || url.pathname.startsWith(`${path}/`));
}

/** What an MCP client says first, without a token. */
const greet = (url: URL, { fetch }: OAuthOptions): Promise<Response> =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'yoke', version: '1.0.0' },
      },
    }),
  }).catch((error: unknown) => {
    throw toOAuthError(error, 'the connector');
  });

/** Whether an MCP server talks to clients that nobody signed in. */
export async function answersAnybody(address: string, options: OAuthOptions): Promise<boolean> {
  const response = await greet(new URL(address), options);
  await response.body?.cancel();
  return (
    response.ok &&
    /^(application\/json|text\/event-stream)\b/.test(response.headers.get('content-type') ?? '')
  );
}

/** A request without a token is refused with a pointer to the metadata, if the server has one. */
async function askWithoutToken(
  url: URL,
  options: OAuthOptions,
): Promise<{ metadataUrl?: URL; scopes?: string[] }> {
  const { allowInsecure } = options;
  const response = await greet(url, options);
  const header = response.headers.get('www-authenticate') ?? '';
  if (response.status !== 401 || !/\bbearer\b/i.test(header)) return {};
  const parameter = (name: string) => new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(header)?.[1];
  const metadata = parameter('resource_metadata');
  const scope = parameter('scope');
  const metadataUrl =
    metadata !== undefined && URL.canParse(metadata) && usable(new URL(metadata), allowInsecure)
      ? new URL(metadata)
      : undefined;
  return {
    ...(metadataUrl && { metadataUrl }),
    ...(scope !== undefined && { scopes: scope.split(' ').filter((word) => word !== '') }),
  };
}

const usable = (url: URL, allowInsecure: boolean): boolean =>
  url.protocol === 'https:' || (allowInsecure && url.protocol === 'http:');

async function authorizationServer(issuer: URL, options: OAuthOptions): Promise<AuthorizationServer> {
  const openId = 'openid-configuration';
  const candidates = [
    wellKnown(issuer, 'oauth-authorization-server'),
    wellKnown(issuer, openId),
    new URL(`${issuer.href.replace(/\/$/, '')}/.well-known/${openId}`),
  ];
  for (const candidate of new Map(candidates.map((url) => [url.href, url])).values()) {
    const response = await get(candidate, options, 'the sign-in server');
    if (response.status !== 200) continue;
    let found: oauth.AuthorizationServer;
    try {
      found = await oauth.processDiscoveryResponse(issuer, response);
    } catch (error) {
      if (error instanceof oauth.OperationProcessingError && error.code === oauth.JSON_ATTRIBUTE_COMPARISON) {
        throw new OAuthError('issuer_mismatch', 'the sign-in server goes by another name than expected');
      }
      throw toOAuthError(error);
    }
    return describe(found, options);
  }
  throw new OAuthError('not_supported', 'the sign-in server does not describe itself (RFC 8414)');
}

function describe(found: oauth.AuthorizationServer, { allowInsecure }: OAuthOptions): AuthorizationServer {
  const { authorization_endpoint: authorization, token_endpoint: token } = found;
  const endpoints = [authorization, token, found.registration_endpoint, found.revocation_endpoint];
  const complete = authorization !== undefined && token !== undefined;
  // The first of them is opened in a browser, so it must not be `javascript:` or the like.
  const safe = endpoints.every(
    (url) => url === undefined || (URL.canParse(url) && usable(new URL(url), allowInsecure)),
  );
  if (!complete || !safe) {
    throw new OAuthError('not_supported', 'the sign-in server does not offer what is needed');
  }
  if (!found.code_challenge_methods_supported?.includes('S256')) {
    throw new OAuthError('not_supported', 'the sign-in server does not support PKCE with S256');
  }
  return {
    issuer: found.issuer,
    authorizationEndpoint: authorization,
    tokenEndpoint: token,
    registrationEndpoint: found.registration_endpoint ?? null,
    revocationEndpoint: found.revocation_endpoint ?? null,
    tokenAuthMethods: found.token_endpoint_auth_methods_supported ?? null,
    namesIssuer: found.authorization_response_iss_parameter_supported === true,
  };
}

const get = (url: URL, { fetch }: OAuthOptions, server: string): Promise<Response> =>
  fetch(url, { headers: { accept: 'application/json' } }).catch((error: unknown) => {
    throw toOAuthError(error, server);
  });

const json = (response: Response): Promise<unknown> => response.json().catch(() => undefined);
