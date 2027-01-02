import type { ErrorCode, Me } from '@yoke/contracts';
import { ME } from '../demo/demo-data.ts';

export interface RecordedCall {
  /** For example `POST /api/v1/me/active-org`, without the query. */
  route: string;
  query: URLSearchParams;
  headers: Headers;
  /** What JSON says, or a file as it is. */
  body: unknown;
}

type Handler = (call: RecordedCall) => Response | Promise<Response>;

export const page = (items: unknown[], nextCursor: string | null = null) =>
  Response.json({ items, nextCursor });
export const apiError = (
  status: number,
  code: ErrorCode,
  message = `Message for ${code}`,
  details?: Record<string, unknown>,
) => Response.json({ error: { code, message, ...(details && { details }) } }, { status });

/** What every page of an organization asks for besides its own content. A test can answer it differently. */
const answerForSidebar = (route: string): Handler | undefined => {
  if (/^GET .*\/sessions\?pinned=/.test(route)) return () => page([]);
  if (/^PUT .*\/seen$/.test(route)) return () => new Response(null, { status: 204 });
  // All sessions says what is still being removed.
  if (/^GET .*\/session-deletions$/.test(route)) return () => Response.json({ deleting: 0, delayed: 0 });
  // The details of a session name its account.
  if (/^GET .*\/harnesses$/.test(route)) return () => page([]);
  // Whether a sign-in of the person for a connection ended.
  if (/^GET .*\/secret-sources$/.test(route)) return () => page([]);
  // So does the overview for what runs on its machine.
  if (/^GET .*\/processes$/.test(route)) return () => page([]);
  if (/^GET .*\/machine-servers$/.test(route)) {
    return () => Response.json({ supported: true, enabled: true, live: false, servers: [] });
  }
  return undefined;
};

/** Answers the API client in place of `fetch` and remembers what it was asked. */
export class FakeServer {
  readonly calls: RecordedCall[] = [];
  readonly #handlers = new Map<string, Handler>();

  constructor(me: Me | null = { ...ME, activeOrganizationSlug: 'acme' }) {
    this.on('GET /api/v1/me', () => (me ? Response.json(me) : apiError(401, 'unauthenticated')));
  }

  on(route: string, handler: Handler): this {
    this.#handlers.set(route, handler);
    return this;
  }

  callsTo(route: string): RecordedCall[] {
    return this.calls.filter((call) => call.route === route);
  }

  readonly fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const { pathname, searchParams } = new URL(url, 'http://test.invalid');
    // The sidebar asks for the same list as the page of all sessions. It says which half it wants.
    const half = searchParams.get('pinned');
    const call: RecordedCall = {
      route: `${init.method ?? 'GET'} ${pathname}${half === null ? '' : `?pinned=${half}`}`,
      query: searchParams,
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body,
    };
    this.calls.push(call);
    const handler = this.#handlers.get(call.route) ?? answerForSidebar(call.route);
    if (!handler) throw new Error(`The test has no answer for ${call.route}`);
    return handler(call);
  };
}

/** A promise a test settles when it wants to, to look at the state in between. */
export function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}
