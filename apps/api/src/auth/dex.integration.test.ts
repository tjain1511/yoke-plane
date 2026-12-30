import type { Me } from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, TestBrowser } from '../testing/api.ts';

/** The Dex of the Compose stack, as this container reaches it. */
const DEX_URL = process.env['TEST_DEX_URL'];
const ISSUER = 'http://127.0.0.1:5556/dex';

const reachable =
  DEX_URL !== undefined &&
  (await fetch(`${DEX_URL}/healthz`, { signal: AbortSignal.timeout(2_000) }).then(
    ({ ok }) => ok,
    () => false,
  ));
if (!reachable) console.warn('SKIPPED: sign-in through Dex, because TEST_DEX_URL is unset or not reachable');

describe.skipIf(!reachable)('sign-in through Dex', () => {
  let api: TestApi;
  beforeAll(async () => {
    api = await startTestApi({
      env: {
        OIDC_INTERNAL_URL: DEX_URL ?? '',
        OIDC_CLIENT_SECRET: process.env['TEST_DEX_CLIENT_SECRET'] ?? '',
      },
    });
  });
  afterAll(() => api.close());

  it('signs a seeded user in with the password form', async () => {
    const started = await fetch(`${api.url}/auth/login?org=acme`, { redirect: 'manual' });
    const loginCookie = started.headers.getSetCookie()[0]?.split(';', 1)[0] ?? '';

    // The browser's part: follow redirects at Dex to its form, and send it.
    const atDex = (location: string, from: string) =>
      new URL(location, from).href.replace(ISSUER, DEX_URL ?? '');
    let url = atDex(started.headers.get('location') ?? '', ISSUER);
    let response = await fetch(url, { redirect: 'manual' });
    while (response.status >= 300 && response.status < 400) {
      url = atDex(response.headers.get('location') ?? '', url);
      response = await fetch(url, { redirect: 'manual' });
    }
    expect(await response.text()).toContain('name="password"');
    response = await fetch(url, {
      method: 'POST',
      body: new URLSearchParams({ login: 'admin@example.test', password: 'password' }),
      redirect: 'manual',
    });
    let location = response.headers.get('location') ?? '';
    while (!location.startsWith('http://127.0.0.1:5173/auth/callback')) {
      expect(response.status).toBeLessThan(400);
      url = atDex(location, url);
      response = await fetch(url, { redirect: 'manual' });
      location = response.headers.get('location') ?? '';
    }

    const callback = new URL(location);
    const finished = await fetch(`${api.url}${callback.pathname}${callback.search}`, {
      redirect: 'manual',
      headers: { cookie: loginCookie },
    });
    expect(finished.status).toBe(302);
    const session = finished.headers.getSetCookie().find((line) => line.startsWith('yoke_session='));
    const me = await new TestBrowser(api.url, session?.split(';', 1)[0] ?? '').get<Me>('/api/v1/me');
    expect(me.body.user.email).toBe('admin@example.test');
    expect(me.body.organizations.map(({ slug }) => slug)).toEqual(['acme', 'globex']);
  });
});
