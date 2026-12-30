import type { Me, SignInErrorReason } from '@yoke/contracts';
import { dexSubject } from '@yoke/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, TestBrowser, type TestApi } from '../testing/api.ts';
import { TestIdp, type TokenFault } from '../testing/idp.ts';

const ISSUER = 'http://127.0.0.1:5556/dex';
const ADMIN = {
  subject: dexSubject('00000000-0000-4000-8000-000000000001'),
  email: 'admin@example.test',
  name: 'admin',
};

const cookiesOf = (response: Response) =>
  response.headers.getSetCookie().map((line) => line.split(';', 1)[0] ?? '');
const cookieLine = (response: Response, name: string) =>
  response.headers.getSetCookie().find((line) => line.startsWith(`${name}=`)) ?? '';

let api: TestApi;
let idp: TestIdp;
beforeAll(async () => {
  idp = await TestIdp.start(ISSUER, ADMIN);
  api = await startTestApi({ env: { OIDC_INTERNAL_URL: idp.url } });
  idp.now = () => api.clock.now();
});
afterAll(async () => {
  await api.close();
  await idp.close();
});

/** What a browser sends when it follows a link. */
const BROWSER = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const errorPage = (reason: SignInErrorReason) => `/sign-in/error?reason=${reason}`;

const login = (query = '') => fetch(`${api.url}/auth/login${query}`, { redirect: 'manual' });

/** Follows a sign-in to the end and returns what the callback answers. */
async function signIn(
  options: { query?: string; fault?: TokenFault; change?: (callback: URL) => void; accept?: string } = {},
): Promise<Response> {
  const started = await login(options.query);
  expect(started.status).toBe(302);
  idp.fault = options.fault ?? {};
  const callback = idp.authorize(started.headers.get('location') ?? '');
  options.change?.(callback);
  return fetch(`${api.url}${callback.pathname}${callback.search}`, {
    redirect: 'manual',
    headers: { cookie: cookiesOf(started).join('; '), accept: options.accept ?? BROWSER },
  });
}

describe('sign-in', () => {
  it('signs in with code, PKCE and nonce, and opens the requested organization', async () => {
    const started = await login();
    const url = new URL(started.headers.get('location') ?? '');
    expect(url.href).toMatch(/^http:\/\/127\.0\.0\.1:5556\/dex\/auth\?/);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      code_challenge_method: 'S256',
      redirect_uri: 'http://127.0.0.1:5173/auth/callback',
    });
    expect(cookieLine(started, 'yoke_login')).toMatch(/HttpOnly/);

    const response = await signIn({ query: '?org=globex&returnTo=/sessions?tab=all' });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/sessions?tab=all');
    const line = cookieLine(response, 'yoke_session');
    expect(line).toMatch(/; Path=\/(;|$)/);
    expect(line).toMatch(/; HttpOnly/);
    expect(line).toMatch(/; SameSite=Lax/);
    expect(line).not.toMatch(/; Secure/);

    const browser = await new TestBrowser(api.url, line.split(';', 1)[0] ?? '').loadCsrf();
    const me = await browser.get<Me>('/api/v1/me');
    expect(me.body).toMatchObject({
      user: { email: 'admin@example.test' },
      activeOrganizationSlug: 'globex',
      organizations: [
        { slug: 'acme', role: 'admin' },
        { slug: 'globex', role: 'viewer' },
      ],
    });
  });

  it('marks cookies secure outside development', async () => {
    const production = await startTestApi({ env: { OIDC_INTERNAL_URL: idp.url, YOKE_ENV: 'production' } });
    try {
      const response = await fetch(`${production.url}/auth/login`, { redirect: 'manual' });
      expect(cookieLine(response, 'yoke_login')).toMatch(/; Secure/);
    } finally {
      await production.close();
    }
  });

  it.each<[string, SignInErrorReason, Parameters<typeof signIn>[0]]>([
    [
      'a wrong state',
      'invalid_state',
      {
        change: (callback) => {
          callback.searchParams.set('state', 'forged');
        },
      },
    ],
    [
      'a code the provider does not know',
      'provider_refused',
      {
        change: (callback) => {
          callback.searchParams.set('code', 'forged');
        },
      },
    ],
    [
      'a callback without a state',
      'invalid_state',
      {
        change: (callback) => {
          callback.searchParams.delete('state');
        },
      },
    ],
    [
      'what the provider refused',
      'provider_refused',
      {
        change: (callback) => {
          callback.searchParams.delete('code');
          callback.searchParams.set('error', 'access_denied');
        },
      },
    ],
    ['a wrong nonce', 'provider_refused', { fault: { claims: { nonce: 'other' } } }],
    [
      'an expired ID token',
      'provider_refused',
      { fault: { claims: { exp: Math.floor(Date.now() / 1000) - 120 } } },
    ],
    ['a wrong audience', 'provider_refused', { fault: { claims: { aud: 'another-client' } } }],
    ['a wrong issuer', 'provider_refused', { fault: { claims: { iss: 'http://evil.test' } } }],
    ['a signature by an unknown key', 'provider_refused', { fault: { unknownKey: true } }],
    ['an unverified email address', 'provider_refused', { fault: { claims: { email_verified: false } } }],
  ])('refuses %s', async (_name, reason, options) => {
    const response = await signIn(options);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(errorPage(reason));
    expect(cookieLine(response, 'yoke_session')).toBe('');

    const forApi = await signIn({ ...options, accept: 'application/json' });
    expect(forApi.status).toBe(401);
    expect(await forApi.json()).toMatchObject({ error: { code: 'unauthenticated' } });
    expect(cookieLine(forApi, 'yoke_session')).toBe('');
  });

  it('refuses a disabled user', async () => {
    const setDisabled = (disabled_at: Date | null) =>
      api.db.owner.updateTable('users').set({ disabled_at }).where('email', '=', ADMIN.email).execute();
    await setDisabled(new Date());
    try {
      expect((await signIn()).headers.get('location')).toBe(errorPage('account_disabled'));
      expect((await signIn({ accept: 'application/json' })).status).toBe(403);
    } finally {
      await setDisabled(null);
    }
  });

  it('signs a user without an organization in, and says what is missing', async () => {
    idp.user = { subject: 'newcomer', email: 'newcomer@example.test', name: 'newcomer' };
    try {
      const response = await signIn({ query: '?returnTo=/o/acme/sessions' });
      expect(response.headers.get('location')).toBe(errorPage('no_organization'));
      const cookie = cookiesOf(response).find((line) => line.startsWith('yoke_session')) ?? '';
      const me = await new TestBrowser(api.url, cookie).get<Me>('/api/v1/me');
      expect(me.body).toMatchObject({ user: { email: 'newcomer@example.test' }, organizations: [] });
    } finally {
      idp.user = ADMIN;
    }
  });

  it('says so when the identity provider is away', async () => {
    const alone = await startTestApi({ env: { OIDC_INTERNAL_URL: 'http://127.0.0.1:9' } });
    try {
      const attempt = (accept: string) =>
        fetch(`${alone.url}/auth/login`, { redirect: 'manual', headers: { accept } });
      const response = await attempt(BROWSER);
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(errorPage('provider_unavailable'));
      expect((await attempt('application/json')).status).toBe(500);
    } finally {
      await alone.close();
    }
  });

  it('refuses a callback without the cookie of its own sign-in, or with an old one', async () => {
    const started = await login();
    const callback = idp.authorize(started.headers.get('location') ?? '');
    const path = `${api.url}${callback.pathname}${callback.search}`;
    const outcome = async (headers: Record<string, string>) =>
      (await fetch(path, { redirect: 'manual', headers })).headers.get('location');
    expect(await outcome({})).toBe(errorPage('expired'));
    api.clock.advance(700);
    const cookie = cookiesOf(started).join('; ');
    expect(await outcome({ cookie })).toBe(errorPage('expired'));
  });

  it.each(['https://evil.test/', '//evil.test', '/\\evil.test'])(
    'refuses to return to %s',
    async (returnTo) => {
      const response = await login(`?returnTo=${encodeURIComponent(returnTo)}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: 'validation_failed' } });
    },
  );

  it('does not link an address that belongs to another identity', async () => {
    idp.user = { ...ADMIN, subject: 'someone-else' };
    try {
      expect((await signIn()).headers.get('location')).toBe(errorPage('email_taken'));
      expect((await signIn({ accept: 'application/json' })).status).toBe(409);
    } finally {
      idp.user = ADMIN;
    }
  });
});

describe('web session', () => {
  it('needs a cookie, and signing out ends it', async () => {
    const anonymous = new TestBrowser(api.url, '');
    expect((await anonymous.get('/api/v1/me')).body.error.code).toBe('unauthenticated');

    const browser = await api.browser('member@example.test');
    const response = await browser.fetch('POST', '/auth/logout');
    expect(response.status).toBe(204);
    expect(cookieLine(response, 'yoke_session')).toMatch(/^yoke_session=;/);
    expect((await browser.get('/api/v1/me')).status).toBe(401);
  });

  it('expires', async () => {
    const response = await signIn();
    const browser = new TestBrowser(
      api.url,
      cookiesOf(response).find((c) => c.startsWith('yoke_session')) ?? '',
    );
    expect((await browser.get('/api/v1/me')).status).toBe(200);
    api.clock.advance(43_201);
    expect((await browser.get('/api/v1/me')).status).toBe(401);
  });

  it('needs the CSRF token of the same session for unsafe requests', async () => {
    const member = await api.browser('member@example.test');
    const other = await api.browser('admin@example.test');
    const { csrfToken } = (await other.get<Me>('/api/v1/me')).body;
    const switchWith = (headers: Record<string, string>) =>
      member.call('POST', '/api/v1/me/active-org', { organizationSlug: 'acme' }, headers);

    for (const token of ['', 'wrong', csrfToken]) {
      const refused = await switchWith({ 'x-csrf-token': token });
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('csrf_failed');
    }
    const without = await fetch(`${api.url}/api/v1/me/active-org`, {
      method: 'POST',
      headers: { cookie: member.cookie },
    });
    expect(without.status).toBe(403);
    expect((await switchWith({})).status).toBe(200);
  });

  it('switches only to an organization of the user', async () => {
    const admin = await api.browser('admin@example.test');
    const path = '/api/v1/me/active-org';
    const switched = await admin.post<Me>(path, { organizationSlug: 'globex' });
    expect(switched.body.activeOrganizationSlug).toBe('globex');
    expect((await admin.get<Me>('/api/v1/me')).body.activeOrganizationSlug).toBe('globex');

    const member = await api.browser('member@example.test');
    expect((await member.post(path, { organizationSlug: 'globex' })).status).toBe(404);
  });

  it('audits sign-in, sign-out and switching, and keeps tokens out of logs and audit', async () => {
    const response = await signIn();
    const cookie = cookiesOf(response).find((c) => c.startsWith('yoke_session')) ?? '';
    const browser = await new TestBrowser(api.url, cookie).loadCsrf();
    await browser.post('/api/v1/me/active-org', { organizationSlug: 'acme' });
    await browser.fetch('POST', '/auth/logout');

    const audit = await api.audit();
    expect(audit.map(({ action }) => action)).toEqual(
      expect.arrayContaining(['auth.sign_in', 'organization.switch', 'auth.sign_out']),
    );
    const { csrfToken } = (await (await api.browser('admin@example.test')).get<Me>('/api/v1/me')).body;
    const written = api.logs.join('') + JSON.stringify(audit);
    expect(api.logs.length).toBeGreaterThan(10);
    expect(written).not.toContain(cookie.split('=')[1]);
    expect(written).not.toContain(csrfToken);
    expect(written).not.toMatch(/[?&]code=/);
  });
});
