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
import { PageName } from '@yoke/contracts';
import {
  findOpenPage,
  findPageVisitor,
  getAccessGrant,
  type PageVisitor,
  type StoredGrant,
  takePageTicket,
  type TenantScope,
  withTenant,
} from '@yoke/db';
import type { FastifyBaseLogger } from 'fastify';
import { isLocalPath } from '../auth/return-to.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { PREVIEW_LABEL, type PreviewFront } from '../previews/front.ts';
import { refuseUpgrade } from '../sockets.ts';
import type { AccessHub } from './hub.ts';
import { MachineConnectionError } from './machine-connection.ts';
import { messagePage, NOT_YOURS, whyNoAnswer } from './page-messages.ts';
import { visitorEnd } from './policy.ts';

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

/** Pages and visitors that are remembered between two checks. */
const MAX_REMEMBERED = 1_000;

type Deps = Pick<ApiDependencies, 'config' | 'db' | 'clock' | 'timings'>;
export interface Place {
  tenant: TenantScope;
  page: StoredGrant;
}
interface Visit extends Place {
  /** Null: anybody, because the page is public. */
  visitor: PageVisitor | null;
}

/**
 * Shows what answers HTTP on a port of a session machine, each page at a host name of its own, so
 * that the browser keeps it apart from the product and from other pages (ADR 0024).
 */
export class PageFront {
  readonly #deps: Deps;
  readonly #hub: AccessHub;
  readonly #previews: PreviewFront;
  readonly #log: FastifyBaseLogger;
  readonly #base: URL | undefined;
  readonly #agents = new Map<string, Agent>();
  readonly #idle = new WeakMap<Duplex, NodeJS.Timeout>();
  readonly #places: Remembered<Place>;
  readonly #visitors: Remembered<PageVisitor>;

  constructor(deps: Deps, hub: AccessHub, previews: PreviewFront, log: FastifyBaseLogger) {
    this.#deps = deps;
    this.#hub = hub;
    this.#previews = previews;
    this.#log = log;
    const { YOKE_PORTS_URL: base } = deps.config;
    this.#base = base === undefined ? undefined : new URL(base);
    // One page is hundreds of requests. A change of rights is noticed as soon as a connection is cut.
    this.#places = new Remembered(deps.timings.accessCheckMs);
    this.#visitors = new Remembered(deps.timings.accessCheckMs);
    hub.onChange(() => {
      this.#places.forget();
      this.#visitors.forget();
    });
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
      const answered =
        label === PREVIEW_LABEL
          ? this.#previews.answer(request, response)
          : this.#answer(label, request, response);
      answered.catch((error: unknown) => {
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
  #labelOf({ headers }: Pick<IncomingMessage, 'headers'>): string | undefined {
    const host = headers.host?.toLowerCase();
    if (!this.#base || host?.endsWith(`.${this.#base.host}`) !== true) return undefined;
    return host.slice(0, -this.#base.host.length - 1);
  }

  async #answer(label: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const place = await this.placeOf(label);
    const target = request.url ?? '/';
    const url = new URL(target, 'http://page');
    if (url.pathname === OPEN_PATH) {
      await this.#enter(place, url.searchParams, response);
      return;
    }
    if (place?.page.isPublic) {
      this.#forward({ ...place, visitor: null }, request, response);
      return;
    }
    if (!isOwnRequest(request, this.#originOf(label))) {
      messagePage(response, 403, NOT_YOURS);
      return;
    }
    const visitor = place && (await this.#visitorOf(place, request));
    if (visitor) this.#forward({ ...place, visitor }, request, response);
    // Whoever follows a link signs in first. The product answers the same for a page that does not exist.
    else if (isNavigation(request) && PageName.safeParse(label).success) {
      const entry = new URL(`/api/v1/pages/${label}`, this.#deps.config.YOKE_PUBLIC_URL);
      if (target !== '/') entry.searchParams.set('path', target);
      response
        .writeHead(302, {
          location: entry.href,
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        })
        .end();
    } else messagePage(response, 401, NOT_YOURS);
  }

  /** The open page at this name. Undefined for everything else that it could be. */
  async placeOf(label: string): Promise<Place | undefined> {
    const { db, clock } = this.#deps;
    const name = PageName.safeParse(label).data;
    if (name === undefined) return undefined;
    const place = await this.#places.get(name, async () => {
      const found = await findOpenPage(db, { name, now: clock.now() });
      if (!found) return undefined;
      const tenant = { organizationId: found.organizationId };
      const page = await withTenant(db, tenant, (trx) => getAccessGrant(trx, tenant, found.id));
      return page && { tenant, page };
    });
    return place && place.page.expiresAt > clock.now() ? place : undefined;
  }

  /** Whether there is a page to get a certificate for. */
  async hasPageAt(host: string): Promise<boolean> {
    const label = this.#labelOf({ headers: { host: host + this.#port } });
    return label === PREVIEW_LABEL || (label !== undefined && (await this.placeOf(label)) !== undefined);
  }
  get #port(): string {
    return this.#base?.port ? `:${this.#base.port}` : '';
  }

  /** Exchanges the ticket in the address for a cookie, so that the address is worth nothing later. */
  async #enter(place: Place | undefined, query: URLSearchParams, response: ServerResponse): Promise<void> {
    const { db, clock } = this.#deps;
    const cookie =
      place &&
      (await withTenant(db, place.tenant, (trx) =>
        takePageTicket(trx, place.tenant, {
          grantId: place.page.id,
          ticket: query.get('ticket') ?? '',
          now: clock.now(),
        }),
      ));
    if (cookie === undefined) {
      this.#log.warn({ grantId: place?.page.id }, 'refused the ticket of a page');
      messagePage(response, 403, NOT_YOURS);
      return;
    }
    const secure = this.#base?.protocol === 'https:' ? '; Secure' : '';
    const path = query.get('path') ?? '/';
    response
      .writeHead(303, {
        location: isLocalPath(path) ? path : '/',
        'set-cookie': `${COOKIE}=${cookie}; Path=/; HttpOnly; SameSite=Lax${secure}`,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      })
      .end();
  }

  /** Who asks, if they may still see the page. */
  async #visitorOf({ tenant, page }: Place, { headers }: IncomingMessage): Promise<PageVisitor | undefined> {
    const cookie = cookiesOf(headers).find(([name]) => name === COOKIE)?.[1];
    if (cookie === undefined) return undefined;
    return this.#visitors.get(`${page.id} ${cookie}`, async () => {
      const visitor = await withTenant(this.#deps.db, tenant, (trx) =>
        findPageVisitor(trx, tenant, { grantId: page.id, cookie }),
      );
      if (!visitor || (await visitorEnd(this.#deps, tenant, page, visitor)) !== null) return undefined;
      return visitor;
    });
  }

  #originOf(label: string): string {
    const { protocol = '', host = '' } = this.#base ?? {};
    return `${protocol}//${label}.${host}`;
  }

  /**
   * Connections of a page are used again, because each costs a round trip to the machine. Not for another
   * sign-in: a connection ends with the one that it was made for.
   */
  #agentOf({ tenant, page, visitor }: Visit): Agent {
    const key = `${page.id} ${visitor?.webSessionId ?? ''}`;
    const known = this.#agents.get(key);
    if (known) return known;
    const agent = new Agent({ keepAlive: true, maxSockets: MAX_CONNECTIONS, maxFreeSockets: 6 });
    agent.createConnection = (_options, created) => {
      this.#hub.connectPage(tenant, page, visitor).then(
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
    this.#agents.set(key, agent);
    // Kept only while there is something to keep.
    setTimeout(
      () => {
        this.#agents.delete(key);
        agent.destroy();
      },
      Math.max(0, page.expiresAt.getTime() - this.#deps.clock.now().getTime()),
    ).unref();
    return agent;
  }

  #forward(visit: Visit, request: IncomingMessage, response: ServerResponse, again = false): void {
    const { page } = visit;
    const local = `localhost:${String(page.port)}`;
    const origin = this.#originOf(page.pageName ?? '');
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
      const reason = error instanceof MachineConnectionError ? error.reason : undefined;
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
    const origin = this.#originOf(label);
    const visit = await this.#socketVisit(label, origin, request);
    if (!visit) {
      refuseUpgrade(socket, 403);
      return;
    }
    const connection = await this.#hub.connectPage(visit.tenant, visit.page, visit.visitor);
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

  async #socketVisit(label: string, origin: string, request: IncomingMessage): Promise<Visit | undefined> {
    const place = await this.placeOf(label);
    if (!place) return undefined;
    if (place.page.isPublic) return { ...place, visitor: null };
    // Any site can open a WebSocket, and the browser adds the cookie.
    const visitor = request.headers.origin === origin ? await this.#visitorOf(place, request) : undefined;
    return visitor && { ...place, visitor };
  }
}

/** Answers that stay good for a moment, unless something changes. Never remembers that there was none. */
class Remembered<T> {
  readonly #known = new Map<string, { value: T; until: number }>();
  readonly #forMs: number;
  /** An answer from before a change must not be kept after it. */
  #changes = 0;

  constructor(forMs: number) {
    this.#forMs = forMs;
  }

  async get(key: string, find: () => Promise<T | undefined>): Promise<T | undefined> {
    const known = this.#known.get(key);
    if (known && known.until > performance.now()) return known.value;
    this.#known.delete(key);
    const changes = this.#changes;
    const value = await find();
    if (value !== undefined && changes === this.#changes) {
      if (this.#known.size >= MAX_REMEMBERED) this.#known.clear();
      this.#known.set(key, { value, until: performance.now() + this.#forMs });
    }
    return value;
  }

  forget(): void {
    this.#changes++;
    this.#known.clear();
  }
}

/** Where a page is. Null for one from before pages had names, and without a setting for them. */
export function addressOfPage(base: string | undefined, { pageName }: StoredGrant): string | null {
  if (base === undefined || pageName === null) return null;
  const { protocol, host } = new URL(base);
  return `${protocol}//${pageName}.${host}/`;
}
/** The address that lets one browser in, once. */
export function entranceOf(address: string, ticket: string, path: string): string {
  const url = new URL(OPEN_PATH, address);
  url.searchParams.set('ticket', ticket);
  if (path !== '/') url.searchParams.set('path', path);
  return url.href;
}

/** Somebody opens it as a page, rather than a script or an image of another one asking for it. */
const isNavigation = ({ method, headers }: IncomingMessage): boolean =>
  method === 'GET' &&
  (headers['sec-fetch-mode'] === 'navigate' ||
    (headers['sec-fetch-mode'] === undefined && headers.accept?.includes('text/html') === true));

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
  const port = local.slice(local.indexOf(':'));
  const itself = ['localhost', '127.0.0.1', '[::1]', '0.0.0.0']
    .flatMap((host) => [`http://${host}${port}`, `https://${host}${port}`])
    .find((address) => location === address || location?.startsWith(`${address}/`) === true);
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
    // What an agent tries out is not for search engines, public or not.
    'x-robots-tag': 'noindex',
  };
}

function endToEnd(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const named = new Set((headers.connection ?? '').split(',').map((name) => name.trim().toLowerCase()));
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !HOP_BY_HOP.has(name) && !named.has(name)),
  );
}
