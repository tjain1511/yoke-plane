import { AccountLimits, type HarnessAccountView, type HarnessKind, RefreshedLimits } from '@yoke/contracts';
import { recordAccountLimits, withTenant } from '@yoke/db';
import type { VendorFetch } from '@yoke/harness-adapters';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';

const ORG = '/api/v1/orgs/acme';
const SETTING = 'usage.liveLimits';
const TOKEN = 'synthetic-codex-access-token';
const REFRESH = 'synthetic-codex-refresh-token';
const LOGIN = JSON.stringify({
  tokens: { access_token: TOKEN, refresh_token: REFRESH, account_id: 'synthetic-codex-account' },
});
const window = (used_percent: number, limit_window_seconds: number) => ({
  ...{ used_percent, limit_window_seconds, reset_at: Math.floor(Date.now() / 1000) + 3_600 },
});
const usage = (used: number) =>
  Response.json({
    plan_type: 'pro',
    rate_limit: { primary_window: window(used, 18_000), secondary_window: window(12, 604_800) },
  });

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
let viewer: TestBrowser;
/** The stand-in for the vendor. */
let answer: () => Response | Promise<Response>;
const asked: { url: string; authorization: string | null }[] = [];
const vendorFetch: VendorFetch = async (url, init) => {
  asked.push({ url, authorization: new Headers(init.headers).get('authorization') });
  return answer();
};

beforeAll(async () => {
  api = await startTestApi({ vendorFetch });
  [admin, member, member2, viewer] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
    api.browser('member2@example.test'),
    api.browser('viewer@example.test'),
  ]);
});
beforeEach(async () => {
  asked.length = 0;
  answer = () => usage(42);
  await api.db.owner.deleteFrom('settings_values').execute();
});
afterAll(() => api.close());

async function addAccount(
  browser: TestBrowser,
  harness: HarnessKind = 'codex',
  credential = LOGIN,
  mode = 'subscription_stored',
): Promise<string> {
  const { status, body } = await browser.call<HarnessAccountView>('POST', `${ORG}/harness-accounts`, {
    ...{ harness, mode, credential, scope: 'personal', label: `plan-${crypto.randomUUID()}` },
  });
  expect(status, JSON.stringify(body)).toBe(201);
  return body.id;
}
const pathOf = (id: string, org = ORG) => `${org}/harness-accounts/${id}/limits/refresh`;
async function refresh(browser: TestBrowser, id: string): Promise<RefreshedLimits> {
  const { status, body } = await browser.call<unknown>('POST', pathOf(id));
  expect(status, JSON.stringify(body)).toBe(200);
  expect(JSON.stringify(body)).not.toMatch(/synthetic-codex/);
  return RefreshedLimits.strict().parse(body);
}
const refused = async (browser: TestBrowser, id: string, org = ORG) => {
  const { status, body } = await browser.call('POST', pathOf(id, org));
  return [status, body.error.code];
};
const stored = async (browser: TestBrowser, id: string) => {
  const { body } = await browser.get<{ items: unknown[] }>(`${ORG}/harness-accounts/limits`);
  return body.items.map((item) => AccountLimits.parse(item)).find(({ account }) => account.id === id);
};
/** As if a turn had reported them. */
async function reportByTurn(accountId: string, usedPercent: number) {
  const { id: sessionId } = await api.createSession(member);
  const { turnId } = await api.post(member, sessionId, 'hello');
  await withTenant(api.db.app, api.acme, (trx) =>
    recordAccountLimits(trx, api.acme, {
      ...{ accountId, turnId, now: api.clock.now() },
      limits: {
        plan: null,
        windows: [{ id: 'codex/300', scope: null, minutes: 300, usedPercent, resetsAt: null }],
      },
    }),
  );
}
const turnOff = async (browser: TestBrowser, place: object) => {
  const { status, body } = await browser.call('PUT', `${ORG}/settings`, {
    ...{ ...place, changes: [{ key: SETTING, value: false }] },
  });
  expect(status, JSON.stringify(body)).toBe(200);
};

describe('asking a vendor for the limits of a plan', () => {
  it('gives the numbers of now, and keeps them for everybody who looks later', async () => {
    const id = await addAccount(member);
    await reportByTurn(id, 5);
    expect(await stored(member, id)).toMatchObject({ source: 'turn', windows: [{ usedPercent: 5 }] });
    api.clock.advance(600);
    const { outcome, limits } = await refresh(member, id);
    expect(outcome).toBe('live');
    expect(limits).toMatchObject({
      ...{ plan: 'pro', source: 'live', observedAt: api.clock.now().toISOString(), counted: [] },
      windows: [
        { id: 'codex/300', usedPercent: 42 },
        { id: 'codex/10080', usedPercent: 12 },
      ],
    });
    expect(await stored(member, id)).toEqual(limits);
    expect(asked).toEqual([
      { url: 'https://chatgpt.com/backend-api/wham/usage', authorization: `Bearer ${TOKEN}` },
    ]);
    // The next turn reports again, about its own window.
    await reportByTurn(id, 44);
    expect(await stored(member, id)).toMatchObject({
      ...{ source: 'turn', plan: 'pro' },
      windows: [{ usedPercent: 44 }, { usedPercent: 12 }],
    });
  });

  it('happens once a minute at most, however many ask', async () => {
    const id = await addAccount(member);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    answer = async () => {
      await gate;
      return usage(50);
    };
    const all = Promise.all([refresh(member, id), refresh(member, id), refresh(member, id)]);
    setTimeout(release, 300);
    expect((await all).map(({ outcome }) => outcome)).toEqual(['live', 'live', 'live']);
    expect(asked).toHaveLength(1);
    answer = () => usage(60);
    api.clock.advance(59);
    expect(await refresh(member, id)).toMatchObject({
      ...{ outcome: 'live', limits: { windows: [{ usedPercent: 50 }, {}] } },
    });
    expect(asked).toHaveLength(1);
    api.clock.advance(1);
    expect(await refresh(member, id)).toMatchObject({ limits: { windows: [{ usedPercent: 60 }, {}] } });
    expect(asked).toHaveLength(2);
  });

  it('leaves the numbers of the last turn when the vendor does not answer, and waits before it tries again', async () => {
    const id = await addAccount(member);
    await reportByTurn(id, 5);
    const before = await stored(member, id);
    answer = () => Promise.reject(new Error(`cannot connect with ${TOKEN}`));
    expect(await refresh(member, id)).toEqual({ outcome: 'unavailable', limits: before });
    answer = () => usage(42);
    expect(await refresh(member, id)).toEqual({ outcome: 'unavailable', limits: before });
    expect(asked).toHaveLength(1);
    api.clock.advance(60);
    answer = () => Response.json({ detail: 'expired' }, { status: 401 });
    expect(await refresh(member, id)).toEqual({ outcome: 'login_refused', limits: before });
    expect(await refresh(member, id)).toMatchObject({ outcome: 'login_refused' });
    // A new login does not wait for the minute of the old one.
    answer = () => usage(42);
    const rotated = await member.call('POST', `${ORG}/harness-accounts/${id}/rotate`, { credential: LOGIN });
    expect(rotated.status).toBe(200);
    expect(await refresh(member, id)).toMatchObject({ outcome: 'live' });
  });

  it('does not happen when the organization or the person turned it off', async () => {
    const id = await addAccount(member);
    await turnOff(member, { scope: 'user' });
    expect(await refresh(member, id)).toMatchObject({ outcome: 'turned_off', limits: { source: null } });
    await api.db.owner.deleteFrom('settings_values').execute();
    await turnOff(admin, { scope: 'organization' });
    expect(await refresh(member, id)).toMatchObject({ outcome: 'turned_off' });
    await api.db.owner.deleteFrom('settings_values').execute();
    const change = { key: 'harness.allowStoredSubscriptions', value: false };
    await admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes: [change] });
    expect(await refresh(member, id)).toMatchObject({ outcome: 'turned_off' });
    expect(asked).toEqual([]);
  });

  it('is not offered where the stored login cannot do it', async () => {
    const id = await addAccount(member, 'claude-code', 'synthetic-setup-token');
    expect(await refresh(member, id)).toMatchObject({ outcome: 'unsupported', limits: { windows: [] } });
    expect(asked).toEqual([]);
  });

  it('is for the owner of the login only', async () => {
    const id = await addAccount(member);
    expect(await refused(member2, id)).toEqual([404, 'not_found']);
    // An admin may read the limits of others, but not use their logins.
    expect(await refused(admin, id)).toEqual([404, 'not_found']);
    expect(await refused(viewer, id)).toEqual([403, 'forbidden']);
    expect(await refused(member, id, '/api/v1/orgs/globex')).toEqual([404, 'not_found']);
    const key = await addAccount(member, 'codex', 'synthetic-key', 'api_key');
    expect(await refused(member, key)).toEqual([404, 'not_found']);
    await member.call('DELETE', `${ORG}/harness-accounts/${id}`);
    expect(await refused(member, id)).toEqual([404, 'not_found']);
    expect(asked).toEqual([]);
  });

  it('is found in the audit log, and leaves the login out of every log', async () => {
    const id = await addAccount(member);
    answer = () => Promise.reject(new Error(`cannot connect with ${TOKEN}`));
    await refresh(member, id);
    const uses = (await api.audit()).filter(
      ({ action, detail }) => action === 'secret.resolve' && detail['harnessAccountId'] === id,
    );
    expect(uses).toMatchObject([{ outcome: 'ok', detail: { purpose: 'limits' } }]);
    expect(api.logs.join('')).toContain('the vendor gave no limits');
    expect(api.logs.join('')).not.toMatch(/synthetic-codex/);
  });
});

it('an account of another organization does not exist, whoever asks', async () => {
  const id = await addAccount(member);
  const both = await api.db.owner
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select('u.email')
    .where('m.organization_id', '=', api.globex.organizationId)
    .execute();
  for (const { email } of both) {
    const browser = await api.browser(email as Parameters<TestApi['browser']>[0]);
    expect((await refused(browser, id, '/api/v1/orgs/globex'))[0]).not.toBe(200);
  }
  expect(asked).toEqual([]);
});
