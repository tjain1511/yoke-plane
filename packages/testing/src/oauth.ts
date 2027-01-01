import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

const escaped = (text: string) =>
  text.replace(/[&<>"]/g, (character) => `&#${String(character.charCodeAt(0))};`);

/** Sends the request again, with the answer of the person in it. */
const signInPage = (query: URLSearchParams) => `<!doctype html>
<html lang="en">
  <head><title>Sign in to the test server</title></head>
  <body>
    <main>
      <h1>Sign in to the test server</h1>
      <form method="get">
        ${[...query].map(([name, value]) => `<input type="hidden" name="${escaped(name)}" value="${escaped(value)}">`).join('')}
        <label>Login <input name="login" required></label>
        <button>Sign in</button>
        <button name="deny" value="1" formnovalidate>Cancel</button>
      </form>
    </main>
  </body>
</html>`;

/** Ways to misbehave. Change them at any time through `faults`. */
export interface OAuthFaults {
  /** Refuse every refresh with this error of RFC 6749. */
  refreshError: string | null;
  /** Answer refreshes, and nothing else, after this time. */
  refreshDelayMs: number;
  /** The `iss` that browsers bring back, instead of the real one. */
  issuer: string | null;
  /** The issuer that the metadata names, instead of the real one. */
  metadataIssuer: string | null;
  /** The address that the protected resource metadata is about, instead of the real one. */
  resource: string | null;
  /** Requests to this path get an answer that never ends, or one of several megabytes. */
  slowPath: string | null;
  oversizedPath: string | null;
  /** Requests to this path are redirected there. */
  redirect: { path: string; to: string } | null;
  noRegistration: boolean;
  /** Answers a registration with 200, as some servers do, where RFC 7591 says 201. */
  registrationStatus: 200 | 201;
  /** Refuses every registration with 403 and a body that is no OAuth error. */
  registrationForbidden: boolean;
  /** Takes a client secret only this way, whatever the metadata says. */
  secretOnlyIn: 'header' | 'body' | null;
  /** Reads Basic credentials as they are, as some servers do, where RFC 6749 wants them form-encoded. */
  rawBasic: boolean;
  /** Answers every token request of a client that it believes with this error, and uses up the code. */
  tokenError: string | null;
  noPkce: boolean;
  noResourceMetadata: boolean;
  noRevocation: boolean;
}
const NO_FAULTS: OAuthFaults = {
  refreshError: null,
  refreshDelayMs: 0,
  issuer: null,
  metadataIssuer: null,
  resource: null,
  slowPath: null,
  oversizedPath: null,
  redirect: null,
  noRegistration: false,
  registrationStatus: 201,
  registrationForbidden: false,
  secretOnlyIn: null,
  rawBasic: false,
  tokenError: null,
  noPkce: false,
  noResourceMetadata: false,
  noRevocation: false,
};

interface Client {
  secret: string | null;
  redirectUris: string[];
}
/** One sign-in of one person. All tokens that came from it end together. */
interface Family {
  login: string;
  clientId: string;
  revoked: boolean;
}

export interface OAuthCounts {
  registrations: number;
  refreshes: number;
  /** Refresh tokens that were used twice, which ends the whole sign-in. */
  reuses: number;
  revocations: number;
  /** Tool calls that ran, and requests that were refused with 401. */
  calls: number;
  refused: number;
  /** Token requests whose client proved who it is. */
  believed: number;
}

export interface OAuthFixture {
  /** The protected MCP server. Its tool `whoami_marker` answers `<login>:<marker>`. */
  url: string;
  issuer: string;
  faults: OAuthFaults;
  counts: OAuthCounts;
  /** Every code, token and client secret that was ever given out, for searches. */
  issued: string[];
  /** How long access tokens work, in seconds. Null leaves `expires_in` out. */
  tokenSeconds: number | null;
  /** Makes the server refuse the access tokens it has given out, whatever it said about their end. */
  expireAccessTokens: () => void;
  /** Ends every sign-in at the server, as an administrator there could. */
  endSignIns: () => void;
  /** How many sign-ins still work, by login. */
  signIns: () => string[];
  addClient: (client: { clientId: string; clientSecret: string | null; redirectUri: string }) => void;
  resetFaults: () => void;
  close: () => Promise<void>;
}

const METHODS = ['none', 'client_secret_basic', 'client_secret_post'];

/**
 * An OAuth 2.1 authorization server and an MCP server that wants its tokens, in this process. People
 * are not asked anything: the browser says who it is with `login=<name>` on the authorization
 * address, or refuses with `deny=1`.
 */
export async function startOAuthFixture({
  host = '127.0.0.1',
  port = 0,
  publicUrl,
  mark = 'synthetic-oauth',
}: {
  host?: string;
  port?: number;
  publicUrl?: string;
  /** What every token starts with. */
  mark?: string;
} = {}): Promise<OAuthFixture> {
  const clients = new Map<string, Client>();
  const codes = new Map<string, { family: Family; challenge: string; redirectUri: string }>();
  const access = new Map<string, Family>();
  const refresh = new Map<string, { family: Family; used: boolean }>();
  const families: Family[] = [];
  const open = new Set<ServerResponse>();

  const issue = (prefix: string): string => {
    const value = `${mark}-${prefix}-${randomBytes(24).toString('hex')}`;
    fixture.issued.push(value);
    return value;
  };
  const end = (family: Family) => {
    family.revoked = true;
  };

  const json = (response: ServerResponse, status: number, body: unknown, headers = {}) => {
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(JSON.stringify(body));
  };
  const oauthError = (response: ServerResponse, error: string, status = 400) => {
    json(response, status, { error });
  };

  /** The client that the request proves to be, or undefined. */
  const clientOf = (request: IncomingMessage, form: URLSearchParams): string | undefined => {
    const [, basic] = /^Basic (.+)$/.exec(request.headers.authorization ?? '') ?? [];
    const pair = basic === undefined ? undefined : Buffer.from(basic, 'base64').toString();
    const { secretOnlyIn, rawBasic } = fixture.faults;
    if (secretOnlyIn === 'body' && pair !== undefined) return undefined;
    if (secretOnlyIn === 'header' && form.has('client_secret')) return undefined;
    const [id, secret] = pair
      ? pair.split(':').map((part) => (rawBasic ? part : decodeURIComponent(part.replaceAll('+', ' '))))
      : [form.get('client_id'), form.get('client_secret')];
    const client = clients.get(id ?? '');
    return client?.secret === (secret ?? null) ? (id ?? undefined) : undefined;
  };

  const giveTokens = (response: ServerResponse, family: Family) => {
    const accessToken = issue('access');
    const refreshToken = issue('refresh');
    access.set(accessToken, family);
    refresh.set(refreshToken, { family, used: false });
    json(response, 200, {
      access_token: accessToken,
      token_type: 'Bearer',
      refresh_token: refreshToken,
      scope: 'mcp:tools',
      ...(fixture.tokenSeconds !== null && { expires_in: fixture.tokenSeconds }),
    });
  };

  const authorize = (request: IncomingMessage, response: ServerResponse, query: URLSearchParams) => {
    const redirectUri = query.get('redirect_uri') ?? '';
    const clientId = query.get('client_id') ?? '';
    // Never redirects to an address that the client did not register.
    if (!clients.get(clientId)?.redirectUris.includes(redirectUri)) {
      oauthError(response, 'invalid_client');
      return;
    }
    // A browser gets a page to sign in on. Whoever says already who signs in gets the answer at once.
    const asks = !query.has('login') && !query.has('deny');
    if (asks && request.headers.accept?.includes('text/html')) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(signInPage(query));
      return;
    }
    const back = new URL(redirectUri);
    const challenge = query.get('code_challenge') ?? '';
    const valid =
      query.get('response_type') === 'code' &&
      query.get('code_challenge_method') === 'S256' &&
      challenge !== '' &&
      query.get('resource') === fixture.url;
    if (!valid) back.searchParams.set('error', 'invalid_request');
    else if (query.has('deny')) back.searchParams.set('error', 'access_denied');
    else {
      const family = { login: query.get('login') ?? 'somebody', clientId, revoked: false };
      const code = issue('code');
      codes.set(code, { family, challenge, redirectUri });
      back.searchParams.set('code', code);
    }
    back.searchParams.set('state', query.get('state') ?? '');
    back.searchParams.set('iss', fixture.faults.issuer ?? fixture.issuer);
    response.writeHead(302, { location: back.href }).end();
  };

  const token = async (request: IncomingMessage, response: ServerResponse, form: URLSearchParams) => {
    const clientId = clientOf(request, form);
    if (clientId === undefined) {
      oauthError(response, 'invalid_client', 401);
      return;
    }
    fixture.counts.believed++;
    if (fixture.faults.tokenError !== null) {
      codes.delete(form.get('code') ?? '');
      oauthError(response, fixture.faults.tokenError);
      return;
    }
    if (form.get('resource') !== fixture.url) {
      oauthError(response, 'invalid_target');
      return;
    }
    if (form.get('grant_type') === 'authorization_code') {
      const code = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      const challenge = createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url');
      const matches =
        code?.family.clientId === clientId &&
        code.redirectUri === form.get('redirect_uri') &&
        code.challenge === challenge;
      if (!matches) {
        oauthError(response, 'invalid_grant');
        return;
      }
      families.push(code.family);
      giveTokens(response, code.family);
      return;
    }
    fixture.counts.refreshes++;
    if (fixture.faults.refreshDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, fixture.faults.refreshDelayMs));
    }
    if (fixture.faults.refreshError !== null) {
      const status = fixture.faults.refreshError === 'server_error' ? 500 : 400;
      oauthError(response, fixture.faults.refreshError, status);
      return;
    }
    const known = refresh.get(form.get('refresh_token') ?? '');
    if (known?.used) {
      fixture.counts.reuses++;
      end(known.family);
    }
    if (known?.family.clientId !== clientId || known.used || known.family.revoked) {
      oauthError(response, 'invalid_grant');
      return;
    }
    known.used = true;
    giveTokens(response, known.family);
  };

  const register = (response: ServerResponse, body: string) => {
    const { redirect_uris: redirectUris, token_endpoint_auth_method: method } = JSON.parse(body) as {
      redirect_uris: string[];
      token_endpoint_auth_method: string;
    };
    if (fixture.faults.registrationForbidden) {
      response.writeHead(403, { 'content-type': 'application/json' }).end('Forbidden');
      return;
    }
    fixture.counts.registrations++;
    const clientId = `client-${randomBytes(6).toString('hex')}`;
    const secret = method === 'none' ? null : issue('client-secret');
    clients.set(clientId, { secret, redirectUris });
    json(response, fixture.faults.registrationStatus, {
      client_id: clientId,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: method,
      ...(secret !== null && { client_secret: secret, client_secret_expires_at: 0 }),
    });
  };

  const revoke = (request: IncomingMessage, response: ServerResponse, form: URLSearchParams) => {
    const clientId = clientOf(request, form);
    if (clientId === undefined) {
      oauthError(response, 'invalid_client', 401);
      return;
    }
    const value = form.get('token') ?? '';
    const family = refresh.get(value)?.family ?? access.get(value);
    fixture.counts.revocations++;
    if (family?.clientId === clientId) end(family);
    response.writeHead(200).end();
  };

  const mcp = (request: IncomingMessage, response: ServerResponse, body: string) => {
    const [, value] = /^Bearer (.+)$/.exec(request.headers.authorization ?? '') ?? [];
    const family = access.get(value ?? '');
    if (!family || family.revoked) {
      fixture.counts.refused++;
      const metadata = `${base}/.well-known/oauth-protected-resource/mcp`;
      const challenge = `Bearer resource_metadata="${metadata}", scope="mcp:tools"`;
      json(response, 401, { error: 'invalid_token' }, { 'www-authenticate': challenge });
      return;
    }
    if (request.method !== 'POST') {
      response.writeHead(405).end();
      return;
    }
    const message = JSON.parse(body) as {
      id?: number;
      method: string;
      params?: { protocolVersion?: string; arguments?: { marker?: string } };
    };
    if (message.id === undefined) {
      response.writeHead(202).end();
      return;
    }
    const answer = (result: unknown) => {
      json(response, 200, { jsonrpc: '2.0', id: message.id, result });
    };
    if (message.method === 'initialize') {
      answer({
        protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'oauth-fixture', version: '1' },
      });
    } else if (message.method === 'tools/list') {
      const inputSchema = { type: 'object', properties: { marker: { type: 'string' } } };
      answer({ tools: [{ name: 'whoami_marker', description: 'Says who calls', inputSchema }] });
    } else if (message.method === 'tools/call') {
      fixture.counts.calls++;
      const text = `${family.login}:${message.params?.arguments?.marker ?? ''}`;
      answer({ content: [{ type: 'text', text }], isError: false });
    } else answer({});
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://fixture');
    const { faults } = fixture;
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString();
    if (pathname === faults.slowPath) {
      response.writeHead(200, { 'content-type': 'application/json' }).write('{');
      return;
    }
    if (pathname === faults.oversizedPath) {
      json(response, 200, { filler: 'x'.repeat(4_000_000) });
      return;
    }
    if (pathname === faults.redirect?.path) {
      response.writeHead(307, { location: faults.redirect.to }).end();
      return;
    }
    if (pathname === '/healthz') json(response, 200, { status: 'ok' });
    else if (pathname === '/mcp') mcp(request, response, body);
    else if (pathname === '/.well-known/oauth-protected-resource/mcp' && !faults.noResourceMetadata) {
      json(response, 200, {
        resource: faults.resource ?? fixture.url,
        authorization_servers: [fixture.issuer],
      });
    } else if (pathname === '/.well-known/oauth-authorization-server/as') {
      json(response, 200, {
        issuer: faults.metadataIssuer ?? fixture.issuer,
        authorization_endpoint: `${fixture.issuer}/authorize`,
        token_endpoint: `${fixture.issuer}/token`,
        response_types_supported: ['code'],
        token_endpoint_auth_methods_supported: METHODS,
        authorization_response_iss_parameter_supported: true,
        ...(!faults.noRegistration && { registration_endpoint: `${fixture.issuer}/register` }),
        ...(!faults.noRevocation && { revocation_endpoint: `${fixture.issuer}/revoke` }),
        ...(!faults.noPkce && { code_challenge_methods_supported: ['S256'] }),
      });
    } else if (pathname === '/as/authorize') authorize(request, response, searchParams);
    else if (pathname === '/as/token') await token(request, response, new URLSearchParams(body));
    else if (pathname === '/as/register') register(response, body);
    else if (pathname === '/as/revoke') revoke(request, response, new URLSearchParams(body));
    else response.writeHead(404).end();
  };

  const server = createServer((request, response) => {
    open.add(response);
    response.on('close', () => open.delete(response));
    handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(400);
      response.end();
    });
  });
  server.listen(port, host);
  await once(server, 'listening');
  const base = publicUrl ?? `http://${host}:${String((server.address() as AddressInfo).port)}`;

  const fixture: OAuthFixture = {
    url: `${base}/mcp`,
    issuer: `${base}/as`,
    faults: { ...NO_FAULTS },
    counts: { believed: 0, registrations: 0, refreshes: 0, reuses: 0, revocations: 0, calls: 0, refused: 0 },
    issued: [],
    tokenSeconds: 3_600,
    expireAccessTokens: () => {
      access.clear();
    },
    endSignIns: () => {
      families.forEach(end);
    },
    signIns: () => families.filter(({ revoked }) => !revoked).map(({ login }) => login),
    addClient: ({ clientId, clientSecret, redirectUri }) => {
      clients.set(clientId, { secret: clientSecret, redirectUris: [redirectUri] });
      if (clientSecret !== null) fixture.issued.push(clientSecret);
    },
    resetFaults: () => {
      Object.assign(fixture.faults, NO_FAULTS);
    },
    close: async () => {
      for (const response of open) response.destroy();
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
  return fixture;
}
