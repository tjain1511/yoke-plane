import {
  Agent,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  request as httpRequest,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { Duplex } from 'node:stream';
import { Id } from '@yoke/contracts';
import { findVisitedPage, type StoredGrant, takePageTicket, type TenantScope, withTenant } from '@yoke/db';
import type { FastifyBaseLogger } from 'fastify';
import type { ApiDependencies } from '../dependencies.ts';
import { refuseUpgrade } from '../sockets.ts';
import type { AccessHub } from './hub.ts';
import { PageConnectionError } from './page-connection.ts';
import { messagePage, NOT_YOURS, whyNoAnswer } from './page-messages.ts';

const COOKIE = 'yoke_page';
/** Below the address of a page. The rest belongs to the machine. */
const OPEN_PATH = '/.yoke/open';
/** At once, for each page. Browsers open six; event streams and WebSockets come on top. */
const MAX_CONNECTIONS = 32;
/** Shorter than the five seconds after which Node's own servers hang up, so that it is rarely them. */
const IDLE_CONNECTION_MS = 2_000;

/** About one connection only (RFC 9110, 7.6.1). */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

type Deps = Pick<ApiDependencies, 'config' | 'db' | 'clock'>;
interface Visit {
  tenant: TenantScope;
  page: StoredGrant;
}

/**
 * Shows what answers HTTP on a port of a session machine, each page at a host name of its own, so
 * that the browser keeps it apart from the product and from other pages (ADR 0024).
 */
export class PageFront {
  readonly #deps: Deps;
  readonly #hub: AccessHub;
  readonly #log: FastifyBaseLogger;
  readonly #base: URL | undefined;
  readonly #agents = new Map<string, Agent>();
  readonly #idle = new WeakMap<Duplex, NodeJS.Timeout>();

  constructor(deps: Deps, hub: AccessHub, log: FastifyBaseLogger) {
    this.#deps = deps;
    this.#hub = hub;
    this.#log = log;
    const { YOKE_PORTS_URL: base } = deps.config;
    this.#base = base === undefined ? undefined : new URL(base);
  }

  /** Takes the requests for pages before anything of the api sees them. */
  standBefore(server: Server): void {
    if (!this.#base) return;
    const others = server.listeners('request') as ((q: IncomingMessage, s: ServerResponse) => void)[];
    server.removeAllListeners('request');
    server.on('request', (request, response) => {
      const label = this.#labelOf(request);
      if (label === undefined) {
        for (const listener of others) listener.call(server, request, response);
        return;
      }
      this.#answer(label, request, response).catch((error: unknown) => {
        this.#log.error({ err: error }, 'could not show a page');
        if (response.headersSent) response.destroy();
        else messagePage(response, 500, whyNoAnswer('platform_unavailable', null));
      });
    });
  }

  close(): void {
    for (const agent of this.#agents.values()) agent.destroy();
    this.#agents.clear();
  }

  /** The first part of a host name below ours, whatever it is. Undefined for every other host. */
  #labelOf({ headers }: IncomingMessage): string | undefined {
    const host = headers.host?.toLowerCase();
    if (!this.#base || host?.endsWith(`.${this.#base.host}`) !== true) return undefined;
    return host.slice(0, -this.#base.host.length - 1);
  }

  async #answer(label: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const grantId = Id.safeParse(label).data;
    if (grantId === undefined) {
      messagePage(response, 404, NOT_YOURS);
      return;
    }
    const url = new URL(request.url ?? '/', 'http://page');
    if (url.pathname === OPEN_PATH) {
      await this.#enter(grantId, url.searchParams.get('ticket') ?? '', response);
      return;
    }
    if (!isOwnRequest(request, this.#originOf(label))) {
      messagePage(response, 403, NOT_YOURS);
      return;
    }
    const visit = await this.#visit(grantId, request);
    if (visit) this.#forward(visit, request, response);
    else messagePage(response, 401, NOT_YOURS);
  }

  /** Exchanges the ticket in the address for a cookie, so that the address is worth nothing later. */
  async #enter(grantId: string, ticket: string, response: ServerResponse): Promise<void> {
    const { db, clock } = this.#deps;
    const { tenant, secret } = unpack(ticket);
    const cookie =
      tenant &&
      (await withTenant(db, tenant, (trx) =>
        takePageTicket(trx, tenant, { grantId, ticket: secret, now: clock.now() }),
      ));
    if (!cookie) {
      this.#log.warn({ grantId }, 'refused the ticket of a page');
      messagePage(response, 403, NOT_YOURS);
      return;
    }
    const secure = this.#base?.protocol === 'https:' ? '; Secure' : '';
    response
      .writeHead(303, {
        location: '/',
        'set-cookie': `${COOKIE}=${pack(tenant, cookie)}; Path=/; HttpOnly; SameSite=Lax${secure}`,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      })
      .end();
  }

  async #visit(grantId: string, { headers }: IncomingMessage): Promise<Visit | undefined> {
    const { db, clock } = this.#deps;
    const value = cookiesOf(headers).find(([name]) => name === COOKIE)?.[1];
    const { tenant, secret } = unpack(value ?? '');
    if (!tenant) return undefined;
    const page = await withTenant(db, tenant, (trx) =>
      findVisitedPage(trx, tenant, { grantId, cookie: secret, now: clock.now() }),
    );
    return page && { tenant, page };
  }

  #originOf(label: string): string {
    const { protocol = '', host = '' } = this.#base ?? {};
    return `${protocol}//${label}.${host}`;
  }

  /** Connections of a page are used again, because each costs a round trip to the machine. */
  #agentOf({ tenant, page }: Visit): Agent {
    const known = this.#agents.get(page.id);
    if (known) return known;
    const agent = new Agent({ keepAlive: true, maxSockets: MAX_CONNECTIONS, maxFreeSockets: 6 });
    agent.createConnection = (_options, created) => {
      this.#hub.connectPage(tenant, page).then(
        (connection) => created?.(null, connection),
        (error: unknown) => created?.(error as Error, undefined as never),
      );
      return undefined;
    };
    agent.on('free', (socket: Duplex) => {
      this.#idle.set(
        socket,
        setTimeout(() => socket.destroy(), IDLE_CONNECTION_MS),
      );
    });
    this.#agents.set(page.id, agent);
    // Kept only while there is something to keep.
    setTimeout(
      () => {
        this.#agents.delete(page.id);
        agent.destroy();
      },
      Math.max(0, page.expiresAt.getTime() - this.#deps.clock.now().getTime()),
    ).unref();
    return agent;
  }

  #forward(visit: Visit, request: IncomingMessage, response: ServerResponse, again = false): void {
    const { page } = visit;
    const local = `localhost:${String(page.port)}`;
    const origin = this.#originOf(page.id);
    const upstream = httpRequest({
      agent: this.#agentOf(visit),
      method: request.method ?? 'GET',
      path: request.url ?? '/',
      headers: headersForMachine(request.headers, origin, local),
      setHost: false,
    });
    upstream.on('socket', (socket) => {
      clearTimeout(this.#idle.get(socket));
    });
    const abandon = () => {
      upstream.destroy();
    };
    response.once('close', abandon);
    upstream.on('error', (error: Error & { code?: string }) => {
      if (response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      // The server hung up on a connection that waited for its next request.
      const { method, headers } = request;
      const hasBody = headers['content-length'] !== undefined || headers['transfer-encoding'] !== undefined;
      const repeatable = (method === 'GET' || method === 'HEAD') && !hasBody;
      if (!again && upstream.reusedSocket && error.code === 'ECONNRESET' && repeatable) {
        response.off('close', abandon);
        this.#forward(visit, request, response, true);
        return;
      }
      const reason = error instanceof PageConnectionError ? error.reason : undefined;
      const message = whyNoAnswer(reason, page.port);
      // The page was over already, and only its row did not say so yet.
      messagePage(response, message === NOT_YOURS ? 401 : 502, message);
    });
    upstream.on('response', (answer) => {
      // The end is seen by the browser as a broken answer, not as a complete one.
      answer.on('error', () => response.destroy());
      response.writeHead(
        answer.statusCode ?? 502,
        answer.statusMessage,
        headersForBrowser(answer.headers, origin, local),
      );
      response.flushHeaders();
      answer.pipe(response);
    });
    if (again) upstream.end();
    else request.pipe(upstream);
  }

  /** WebSockets of a page, with which development servers reload it. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const label = this.#labelOf(request);
    if (label === undefined) return false;
    socket.on('error', () => undefined);
    this.#join(label, request, socket, head).catch((error: unknown) => {
      this.#log.error({ err: error }, 'could not open a WebSocket of a page');
      refuseUpgrade(socket, 502);
    });
    return true;
  }

  async #join(label: string, request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const grantId = Id.safeParse(label).data;
    const origin = this.#originOf(label);
    // Any site can open a WebSocket, and the browser adds the cookie.
    const visit =
      grantId !== undefined && request.headers.origin === origin
        ? await this.#visit(grantId, request)
        : undefined;
    if (!visit) {
      refuseUpgrade(socket, 403);
      return;
    }
    const connection = await this.#hub.connectPage(visit.tenant, visit.page);
    connection.on('error', () => socket.destroy());
    connection.on('close', () => socket.destroy());
    socket.on('close', () => connection.destroy());
    const headers: OutgoingHttpHeaders = {
      ...headersForMachine(request.headers, origin, `localhost:${String(visit.page.port)}`),
      connection: 'Upgrade',
      upgrade: request.headers.upgrade,
    };
    const lines = Object.entries(headers).flatMap(([name, value]) =>
      value === undefined ? [] : [value].flat().map((one) => `${name}: ${String(one)}`),
    );
    connection.write(
      Buffer.from([`GET ${request.url ?? '/'} HTTP/1.1`, ...lines, '', ''].join('\r\n'), 'latin1'),
    );
    if (head.length > 0) connection.write(head);
    socket.pipe(connection).pipe(socket);
  }
}

/** The tenant comes along, because the host name says only which page. It proves nothing by itself. */
const pack = ({ organizationId }: TenantScope, secret: string): string => `${organizationId}.${secret}`;
export const pageAddress = (base: string, page: StoredGrant, tenant: TenantScope, ticket: string): string => {
  const { protocol, host } = new URL(base);
  return `${protocol}//${page.id}.${host}${OPEN_PATH}?ticket=${pack(tenant, ticket)}`;
};
function unpack(value: string): { tenant: TenantScope | undefined; secret: string } {
  const at = value.indexOf('.');
  const organizationId = Id.safeParse(value.slice(0, Math.max(0, at))).data;
  return {
    tenant: organizationId === undefined ? undefined : { organizationId },
    secret: value.slice(at + 1),
  };
}

const cookiesOf = (headers: IncomingHttpHeaders): [string, string][] =>
  (headers.cookie ?? '').split(';').flatMap((pair): [string, string][] => {
    const at = pair.indexOf('=');
    return at < 0 ? [] : [[pair.slice(0, at).trim(), pair.slice(at + 1).trim()]];
  });

/**
 * Whether a request comes from the page itself or from a person who follows a link. Pages of the same
 * installation are one site to a browser, so its cookies alone do not keep them apart.
 */
function isOwnRequest({ headers, method }: IncomingMessage, origin: string): boolean {
  const site = headers['sec-fetch-site'];
  if (site === undefined || site === 'same-origin' || site === 'none') {
    return headers.origin === undefined || headers.origin === origin || site === 'same-origin';
  }
  return headers['sec-fetch-mode'] === 'navigate' && (method === 'GET' || method === 'HEAD');
}

/** To the server it looks as if a browser on the machine asked. Many answer to `localhost` only. */
function headersForMachine(headers: IncomingHttpHeaders, origin: string, local: string): OutgoingHttpHeaders {
  const kept = endToEnd(headers);
  for (const name of Object.keys(kept)) {
    if (name === 'forwarded' || name.startsWith('x-forwarded-') || name === 'x-real-ip') {
      Reflect.deleteProperty(kept, name);
    }
  }
  const cookies = cookiesOf(headers).filter(([name]) => name !== COOKIE);
  const { cookie: _all, ...rest } = kept;
  return {
    ...rest,
    host: local,
    ...(headers.origin === origin && { origin: `http://${local}` }),
    ...(headers.referer?.startsWith(`${origin}/`) === true && {
      referer: `http://${local}${headers.referer.slice(origin.length)}`,
    }),
    ...(cookies.length > 0 && { cookie: cookies.map((pair) => pair.join('=')).join('; ') }),
    // Set by hand, so that a body without a length stays a body.
    ...(headers['transfer-encoding'] !== undefined && { 'transfer-encoding': 'chunked' }),
  };
}

function headersForBrowser(headers: IncomingHttpHeaders, origin: string, local: string): OutgoingHttpHeaders {
  const { 'strict-transport-security': _forAllPages, 'set-cookie': cookies, ...kept } = endToEnd(headers);
  const { location } = headers;
  const itself = [`http://${local}`, `http://127.0.0.1:${local.split(':')[1] ?? ''}`].find(
    (address) => location === address || location?.startsWith(`${address}/`) === true,
  );
  const own = [cookies ?? []]
    .flat()
    .map(String)
    .filter((cookie) => !cookie.trimStart().startsWith(`${COOKIE}=`))
    // For this page only, never for the others.
    .map((cookie) => cookie.replace(/;\s*domain=[^;]*/gi, ''));
  return {
    ...kept,
    ...(location !== undefined &&
      itself !== undefined && { location: origin + location.slice(itself.length) }),
    ...(own.length > 0 && { 'set-cookie': own }),
  };
}

function endToEnd(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const named = new Set((headers.connection ?? '').split(',').map((name) => name.trim().toLowerCase()));
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !HOP_BY_HOP.has(name) && !named.has(name)),
  );
}
