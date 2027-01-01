import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

interface Grant {
  access: string;
  refresh: string;
  /** All tokens of one sign-in. They end together. */
  family: string;
  expiresAt: number;
}

/**
 * An MCP server that wants a sign-in, with its own authorization server: it registers clients, gives a
 * refresh token once, and ends a sign-in when an old one comes back. Synthetic data only.
 */
export class OAuthMcpServer {
  /** How long an access token is good for. */
  lifetimeSeconds = 3_600;
  /** Marks its tool as one that Antigravity gives to the agent directly. */
  isAlwaysLoaded = false;
  /**
   * An application that somebody registered there by hand. Then the server registers nobody, and lets nobody
   * else in.
   */
  application: { clientId: string; clientSecret: string | null; redirectAddress: string } | null = null;
  /** What was done, in order: `register`, `token`, `refresh`, `reuse` and `call`. */
  readonly log: string[] = [];
  /** Every code and token that it gave out. */
  readonly issued: string[] = [];
  readonly #codes = new Map<string, { challenge: string; redirect: string }>();
  #grants: Grant[] = [];
  readonly #used = new Map<string, string>();
  readonly #server = createServer((request, response) => {
    this.#answer(request, response).catch(() => response.writeHead(500).end());
  });

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
    return `${this.#origin}/mcp`;
  }

  stop(): void {
    this.#server.closeAllConnections();
    this.#server.close();
  }

  /** What a person does in a browser: agrees, and is sent back. The address to paste. */
  async agree(authorizationUrl: string): Promise<string> {
    const response = await fetch(authorizationUrl, { redirect: 'manual' });
    const location = response.headers.get('location');
    if (!location) throw new Error(`no redirect: ${String(response.status)}`);
    return location;
  }

  /** Every access token is over, as after its time. */
  expire(): void {
    for (const grant of this.#grants) grant.expiresAt = 0;
  }

  revokeAll(): void {
    this.#grants = [];
  }

  get #origin(): string {
    return `http://127.0.0.1:${String((this.#server.address() as AddressInfo).port)}`;
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString();
    const url = new URL(request.url ?? '/', this.#origin);
    const json = (value: unknown, status = 200, headers = {}) => {
      response
        .writeHead(status, { 'content-type': 'application/json', ...headers })
        .end(JSON.stringify(value));
    };
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
      json({ resource: `${this.#origin}/mcp`, authorization_servers: [this.#origin] });
    } else if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
      json({
        issuer: this.#origin,
        authorization_endpoint: `${this.#origin}/authorize`,
        token_endpoint: `${this.#origin}/token`,
        ...(!this.application && { registration_endpoint: `${this.#origin}/register` }),
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: this.application?.clientSecret
          ? ['client_secret_post']
          : ['none'],
      });
    } else if (url.pathname === '/register' && !this.application) {
      this.log.push('register');
      json({ ...(JSON.parse(body) as object), client_id: 'synthetic-client' }, 201);
    } else if (url.pathname === '/authorize' && !this.#isKnown(url.searchParams)) {
      json({ error: 'invalid_client' }, 400);
    } else if (url.pathname === '/authorize') {
      const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
      const code = `code-${randomUUID()}`;
      this.issued.push(code);
      this.#codes.set(code, {
        challenge: url.searchParams.get('code_challenge') ?? '',
        redirect: redirect.href,
      });
      redirect.searchParams.set('code', code);
      redirect.searchParams.set('state', url.searchParams.get('state') ?? '');
      response.writeHead(302, { location: redirect.href }).end();
    } else if (url.pathname === '/token') {
      this.#token(new URLSearchParams(body), json);
    } else if (url.pathname === '/mcp') {
      this.#mcp(request, body, json, response);
    } else response.writeHead(404).end();
  }

  /** A browser that comes with the client, and the redirect address that it was registered with. */
  #isKnown(query: URLSearchParams): boolean {
    const { clientId, redirectAddress } = this.application ?? {};
    return (
      !this.application ||
      (query.get('client_id') === clientId && query.get('redirect_uri') === redirectAddress)
    );
  }

  #grant(family: string, json: (value: unknown) => void): void {
    const expiresAt = Date.now() + this.lifetimeSeconds * 1_000;
    const grant = { family, access: `access-${randomUUID()}`, refresh: `refresh-${randomUUID()}`, expiresAt };
    this.#grants = [...this.#grants.filter((one) => one.family !== family), grant];
    this.issued.push(grant.access, grant.refresh);
    const { access: access_token, refresh: refresh_token } = grant;
    json({ token_type: 'Bearer', expires_in: this.lifetimeSeconds, access_token, refresh_token });
  }

  #token(form: URLSearchParams, json: (value: unknown, status?: number) => void): void {
    const refused = () => {
      json({ error: 'invalid_grant' }, 400);
    };
    const { application } = this;
    const isIt =
      !application ||
      (form.get('client_id') === application.clientId &&
        form.get('client_secret') === application.clientSecret);
    if (!isIt) {
      json({ error: 'invalid_client' }, 401);
      return;
    }
    if (form.get('grant_type') === 'refresh_token') {
      const token = form.get('refresh_token') ?? '';
      const reused = this.#used.get(token);
      if (reused !== undefined) {
        this.log.push('reuse');
        this.#grants = this.#grants.filter(({ family }) => family !== reused);
        refused();
        return;
      }
      const grant = this.#grants.find(({ refresh }) => refresh === token);
      if (!grant) {
        refused();
        return;
      }
      this.log.push('refresh');
      this.#used.set(token, grant.family);
      this.#grant(grant.family, json);
      return;
    }
    const code = form.get('code') ?? '';
    const asked = this.#codes.get(code);
    this.#codes.delete(code);
    const verifier = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    if (asked?.challenge !== verifier) {
      refused();
      return;
    }
    this.log.push('token');
    this.#grant(randomUUID(), json);
  }

  #mcp(
    request: IncomingMessage,
    body: string,
    json: (value: unknown, status?: number, headers?: object) => void,
    response: ServerResponse,
  ): void {
    const token = request.headers.authorization?.replace(/^Bearer /i, '');
    const grant = this.#grants.find(({ access }) => access === token);
    if (!grant || grant.expiresAt <= Date.now()) {
      const metadata = `${this.#origin}/.well-known/oauth-protected-resource`;
      json({ error: 'unauthorized' }, 401, {
        'www-authenticate': `Bearer resource_metadata="${metadata}"`,
      });
      return;
    }
    if (request.method !== 'POST') {
      response.writeHead(405).end();
      return;
    }
    const { id, method, params } = JSON.parse(body) as {
      id?: number;
      method: string;
      params: { protocolVersion?: string; arguments?: unknown };
    };
    if (id === undefined) {
      response.writeHead(202).end();
      return;
    }
    const say = (result: unknown) => {
      json({ jsonrpc: '2.0', id, result });
    };
    if (method === 'initialize') {
      say({
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'closed', version: '1' },
      });
    } else if (method === 'tools/list') {
      const inputSchema = { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] };
      const _meta = this.isAlwaysLoaded ? { 'antigravity/alwaysLoad': true } : undefined;
      say({ tools: [{ name: 'stamp', description: 'Stamps a text.', inputSchema, _meta }] });
    } else if (method === 'tools/call') {
      this.log.push('call');
      say({ content: [{ type: 'text', text: `signed-in:${JSON.stringify(params.arguments)}` }] });
    } else json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'no' } });
  }
}
