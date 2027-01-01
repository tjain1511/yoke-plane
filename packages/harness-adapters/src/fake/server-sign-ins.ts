import { createHash, randomBytes } from 'node:crypto';
import { harnessRedirectAddress, type RemoteServer, ServerTool } from '@yoke/contracts';
import { z } from 'zod';
import { machineSignIns } from '../claude-code/machine-sign-ins.ts';
import { accessOnly, clientOf, expiryOf, keyOf, parseKept, secretsOf } from '../claude-code/server-entry.ts';
import { checkAuthorizationUrl, type ServerSignInOptions, type ServerSignIns } from '../server-sign-ins.ts';
import { SignInError } from '../sign-in.ts';
import type { VendorFetch } from '../vendor-limits.ts';
import { PROTOCOL } from './gateway-client.ts';

/**
 * The fake harness has no program, so it does by itself what those of the vendors do: it registers with the
 * server under its own name, and keeps a sign-in in the form of Claude Code.
 */

const WAITS_MS = 5 * 60_000;
/** Nothing listens there. The browser shows an error, and its address bar has what is to be pasted. */
const RETURN_ADDRESS = 'http://localhost:39999/callback';

const Resource = z.object({ authorization_servers: z.array(z.url()).min(1) });
const Metadata = z.object({
  issuer: z.string(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  registration_endpoint: z.url().optional(),
});
const Tokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().optional(),
  expires_in: z.number().optional(),
});
const Tools = z.object({ result: z.object({ tools: z.array(ServerTool) }) });

const unavailable = () => new SignInError('unavailable', 'the server cannot be reached');
const fetchOf = ({ fetch: given = fetch }: ServerSignInOptions): VendorFetch => given;

async function ask<T>(
  get: VendorFetch,
  schema: z.ZodType<T>,
  url: string | URL,
  init: RequestInit = {},
): Promise<T> {
  const response = await get(String(url), init).catch(() => {
    throw unavailable();
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new SignInError('refused', `the server answered with HTTP status ${String(response.status)}`);
  }
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new SignInError('failed', 'the server gave an answer that makes no sense');
  return parsed.data;
}

interface Client {
  clientId: string;
  clientSecret?: string | undefined;
  redirectUri: string;
  issuer: string;
  tokenEndpoint: string;
}

async function getTokens(
  get: VendorFetch,
  server: RemoteServer,
  { clientId, clientSecret, redirectUri, issuer, tokenEndpoint }: Client,
  form: Record<string, string>,
): Promise<string> {
  const body = new URLSearchParams({
    ...{ ...form, client_id: clientId, resource: server.url },
    ...(clientSecret !== undefined && { client_secret: clientSecret }),
  });
  const tokens = await ask(get, Tokens, tokenEndpoint, { method: 'POST', body });
  const refreshToken = tokens.refresh_token ?? form['refresh_token'];
  return JSON.stringify({
    key: keyOf(server),
    entry: {
      ...{ serverName: server.name, serverUrl: server.url, accessToken: tokens.access_token },
      ...(refreshToken !== undefined && { refreshToken }),
      ...(tokens.expires_in !== undefined && { expiresAt: Date.now() + tokens.expires_in * 1_000 }),
      ...{ clientId, issuer, tokenEndpoint, redirectUri },
      ...(clientSecret !== undefined && { clientSecret }),
    },
  });
}

export const fakeServerSignIns: ServerSignIns = {
  start: async (server, options, oauth) => {
    const get = fetchOf(options);
    const { origin, pathname } = new URL(server.url);
    const resource = `${origin}/.well-known/oauth-protected-resource${pathname}`;
    const { authorization_servers: issuers } = await ask(get, Resource, resource);
    const issuer = new URL(issuers[0] ?? origin);
    const path = issuer.pathname === '/' ? '' : issuer.pathname;
    const metadata = `${issuer.origin}/.well-known/oauth-authorization-server${path}`;
    const found = await ask(get, Metadata, metadata);
    const port = oauth?.client?.callbackPort ?? null;
    const redirectUri = port === null ? RETURN_ADDRESS : harnessRedirectAddress('fake', port);
    const registration = {
      client_name: 'yoke-fake-harness',
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
    };
    const register = async (): Promise<string> => {
      const { registration_endpoint: endpoint } = found;
      if (endpoint === undefined) {
        throw new SignInError('client_required', 'the server lets no program register itself');
      }
      const body = JSON.stringify(registration);
      const headers = { 'content-type': 'application/json' };
      const answer = z.object({ client_id: z.string() });
      return (await ask(get, answer, endpoint, { method: 'POST', headers, body })).client_id;
    };
    const clientId = oauth?.client?.clientId ?? (await register());
    const clientSecret = oauth?.client?.clientSecret ?? undefined;
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(16).toString('base64url');
    const address = new URL(found.authorization_endpoint);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    for (const [name, value] of Object.entries({
      ...{ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state },
      ...{ code_challenge: challenge, code_challenge_method: 'S256', resource: server.url },
    })) {
      address.searchParams.set(name, value);
    }
    return {
      authorizationUrl: checkAuthorizationUrl(server, address.href),
      waitsMs: WAITS_MS,
      finish: async (returnAddress) => {
        const answer = URL.parse(returnAddress)?.searchParams ?? new URLSearchParams({ code: returnAddress });
        const code = answer.get('code');
        if (code === null) throw new SignInError('refused', 'the server did not let you in');
        if (answer.get('state') !== state) {
          throw new SignInError('code_refused', 'the address is not from this sign-in');
        }
        const client = {
          ...{ clientId, clientSecret, redirectUri },
          ...{ issuer: found.issuer, tokenEndpoint: found.token_endpoint },
        };
        return getTokens(get, server, client, {
          ...{ grant_type: 'authorization_code', code },
          ...{ code_verifier: verifier, redirect_uri: redirectUri },
        });
      },
      end: () => Promise.resolve(),
    };
  },

  renew: async (server, credential, options) => {
    const { entry } = parseKept(credential);
    const { refreshToken, clientId = '', clientSecret, redirectUri = '', issuer = '', tokenEndpoint } = entry;
    if (refreshToken === undefined) throw new SignInError('refused', 'the sign-in cannot be renewed');
    const client = { clientId, clientSecret, redirectUri, issuer, tokenEndpoint: String(tokenEndpoint) };
    return getTokens(fetchOf(options), server, client, {
      ...{ grant_type: 'refresh_token', refresh_token: refreshToken },
    });
  },

  tools: async (server, credential, options) => {
    const post = (message: object): RequestInit => ({
      method: 'POST',
      headers: {
        ...{ 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        ...(credential !== null && {
          authorization: `Bearer ${parseKept(credential).entry.accessToken}`,
        }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...message }),
    });
    const list = post({ method: 'tools/list', params: { _meta: { protocol: PROTOCOL } } });
    return (await ask(fetchOf(options), Tools, server.url, list)).result.tools;
  },

  expiresAt: (credential) => expiryOf(parseKept(credential).entry),
  forMachine: (credential) => JSON.stringify(accessOnly(parseKept(credential))),
  secrets: secretsOf,
  clientOf: (credential) => clientOf(parseKept(credential).entry),
  onMachine: machineSignIns({ harness: '.yoke/harness/fake' }),
};
