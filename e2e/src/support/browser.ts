import { randomUUID } from 'node:crypto';
import { ErrorEnvelope, Invitation, Me } from '@yoke/contracts';
import { WebSocket } from 'ws';
import type { z } from 'zod';

/** Another installation, such as the hosted one, is tested by naming its address and its organization. */
const WEB = process.env['E2E_WEB_URL'] ?? 'http://127.0.0.1:5173';
export const ORGANIZATION = process.env['E2E_ORGANIZATION'] ?? 'acme';
const API = 'http://api:8080';

export type User = 'admin' | 'member' | 'member2' | 'viewer';
/** People in deploy/dex/config.yaml who belong to one scenario file each. */
export type OwnPerson = 'repositories' | 'workspace' | 'skills';

export interface Request {
  method?: string;
  body?: unknown;
  /** Sent as it is, instead of a `body`. */
  file?: Uint8Array<ArrayBuffer>;
  /** Another address of the same installation. */
  at?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/** An address as HTML has it. Dex writes the plus signs as numbers, and a `#` would cut the address off. */
const addressIn = (attribute: string): string =>
  attribute
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replaceAll('&amp;', '&');

/** One person's browser: keeps cookies, follows redirects, and speaks to the web address only. */
export class Browser {
  /** Everything the server ever sent to this browser, to search for what it must not see. */
  readonly received: string[] = [];
  /** Name and value by origin. */
  readonly #cookies = new Map<string, Map<string, string>>();
  #me: Me | undefined;

  /** Signs in through the login form of the identity provider. */
  static signIn(user: User): Promise<Browser> {
    return Browser.signInAs(`${user}@example.test`, 'password');
  }
  /**
   * A member whom no other scenario file uses. Needed by every file that changes what all sessions of a person
   * have, such as a git account or a skill that is on by default: the files run side by side, and the sessions
   * of `member` and `member2` in the others would get it too. Once for each file, in `beforeAll`.
   */
  static async signInOwn(person: OwnPerson): Promise<Browser> {
    const admin = await Browser.signIn('admin');
    await admin.post(`/orgs/${ORGANIZATION}/invitations`, Invitation, { email: `${person}@example.test` });
    return Browser.signInAs(`${person}@example.test`, 'password');
  }
  static async signInAs(login: string, password: string): Promise<Browser> {
    const browser = new Browser();
    let form = await browser.#navigate(new URL(`/auth/login?org=${ORGANIZATION}`, WEB));
    let html = await form.response.text();
    // With more than one way to sign in, Dex asks for the way first.
    const way = /<a[^>]*\shref="([^"]*)"(?:(?!<\/a>)[^])*Log in with Email/.exec(html)?.[1];
    if (way) {
      form = await browser.#navigate(new URL(addressIn(way), form.url));
      html = await form.response.text();
    }
    const action = /<form[^>]*\saction="([^"]*)"/.exec(html)?.[1];
    if (!html.includes('name="password"')) throw new Error(`no login form at ${form.url.href}`);
    const landed = await browser.#navigate(new URL(addressIn(action ?? ''), form.url), {
      method: 'POST',
      body: new URLSearchParams({ login, password }),
    });
    await landed.response.text();
    if (landed.url.origin !== WEB || !landed.response.ok) {
      throw new Error(`sign-in ended at ${landed.url.origin} with ${String(landed.response.status)}`);
    }
    browser.#me = await browser.get('/me', Me);
    return browser;
  }

  get me(): Me {
    if (!this.#me) throw new Error('not signed in');
    return this.#me;
  }
  /** What only this browser and the server know. */
  get credentials(): string[] {
    return [...(this.#cookies.get(WEB)?.values() ?? []), this.me.csrfToken];
  }

  /** A request of the web app, with the CSRF token when there is one. `path` starts below /api/v1. */
  async fetch(
    path: string,
    { method = 'GET', body, file, at = WEB, headers, signal }: Request = {},
  ): Promise<Response> {
    return this.#request(new URL(`/api/v1${path}`, at), {
      method,
      headers: {
        ...(at !== WEB && { cookie: this.#webCookies() }),
        ...(this.#me && method !== 'GET' && { 'x-csrf-token': this.#me.csrfToken }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      ...(file && { body: file }),
      ...(signal && { signal }),
    });
  }

  async call(path: string, request?: Request): Promise<{ status: number; body: unknown }> {
    const response = await this.fetch(path, request);
    const text = await response.text();
    this.received.push(text);
    return { status: response.status, body: text === '' ? undefined : (JSON.parse(text) as unknown) };
  }

  /** Reads a resource and checks it against its contract. */
  async get<T extends z.ZodType>(path: string, schema: T): Promise<z.output<T>> {
    return accepted(await this.call(path), schema);
  }
  /** Sends an unsafe request that must succeed, with a fresh idempotency key unless one is given. */
  async post<T extends z.ZodType>(
    path: string,
    schema: T,
    body?: unknown,
    key?: string,
  ): Promise<z.output<T>> {
    return accepted(await this.call(path, post(body, key)), schema);
  }

  /** `403 forbidden`, for example. `ok` when the request was not refused at all. */
  async refusal(path: string, request?: Request): Promise<string> {
    const { status, body } = await this.call(path, request);
    return status < 400 ? 'ok' : `${String(status)} ${ErrorEnvelope.parse(body).error.code}`;
  }

  /**
   * Opens a page of another site, which sends the browser back to the product, and returns the path
   * where that leads. The way back goes straight to the api with the cookies of the web address: the
   * development proxy does not forward /oauth/ yet, as the production one does.
   */
  async leaveAndComeBack(address: string): Promise<string> {
    const away = await this.#request(new URL(address), {});
    const back = new URL(away.headers.get('location') ?? '');
    if (back.origin !== WEB) throw new Error(`sent to ${back.origin}`);
    const response = await fetch(new URL(`${back.pathname}${back.search}`, API), {
      headers: { cookie: this.#webCookies() },
      redirect: 'manual',
    });
    return response.headers.get('location') ?? '';
  }

  /** A WebSocket with the cookies of the web app, as a page of it opens one. `path` is a whole path. */
  openSocket(path: string, { at = WEB, origin = WEB } = {}): WebSocket {
    return new WebSocket(new URL(path, at.replace('http', 'ws')), {
      headers: { cookie: this.#webCookies(), origin },
    });
  }

  #webCookies(): string {
    return [...(this.#cookies.get(WEB) ?? [])].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  async #navigate(url: URL, init: RequestInit = {}): Promise<{ url: URL; response: Response }> {
    let response = await this.#request(url, init);
    let at = url;
    for (let hops = 0; response.status >= 300 && response.status < 400; hops++) {
      if (hops === 10) throw new Error(`too many redirects at ${at.href}`);
      at = new URL(response.headers.get('location') ?? '', at);
      response = await this.#request(at, {});
    }
    return { url: at, response };
  }

  async #request(url: URL, init: RequestInit): Promise<Response> {
    const jar = this.#cookies.get(url.origin) ?? new Map<string, string>();
    this.#cookies.set(url.origin, jar);
    const headers = new Headers(init.headers);
    if (jar.size > 0) headers.set('cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '));
    const response = await fetch(url, { ...init, headers, redirect: 'manual' });
    for (const line of response.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (value === '' || /;\s*max-age=0/i.test(line)) jar.delete(name);
      else jar.set(name, value);
    }
    return response;
  }
}

export const post = (body?: unknown, key: string = randomUUID()): Request => ({
  method: 'POST',
  body,
  headers: { 'idempotency-key': key },
});

export function accepted<T extends z.ZodType>(
  { status, body }: { status: number; body: unknown },
  schema: T,
): z.output<T> {
  if (status >= 400) throw new Error(`refused with ${String(status)}: ${JSON.stringify(body)}`);
  return schema.parse(body);
}
