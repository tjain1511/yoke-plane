import type { ErrorEnvelope, HarnessKind, Message, Session } from '@yoke/contracts';
import { HarnessAccountView, HarnessView } from '@yoke/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, notifyMachine, RawRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const ACCOUNTS = `${ORG}/harness-accounts`;
/** Every value that is ever stored contains this. */
const MARK = 'synthetic-harness-secret';
const DEV = 'synthetic-development-value';
const AUTH_JSON = JSON.stringify({ tokens: { access_token: `${MARK}-codex` } });

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let viewer: TestBrowser;
const cleanups: (() => unknown)[] = [];
/** Bodies of every answer, to look for credentials at the end. */
const answers: unknown[] = [];

beforeAll(async () => {
  api = await startTestApi({
    env: {
      YOKE_ENABLED_HARNESSES: 'fake,claude-code,codex',
      YOKE_DEV_TURN_ENV: JSON.stringify({ EXAMPLE: DEV }),
    },
  });
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
  viewer = await api.browser('viewer@example.test');
  // Also an admin elsewhere, so that a refusal there is about the resource and not the role.
  await api.db.owner
    .updateTable('memberships')
    .set({ role: 'admin' })
    .where('organization_id', '=', api.globex.organizationId)
    .where('user_id', '=', api.acme.userId)
    .execute();
});
beforeEach(async () => {
  await api.db.owner.updateTable('harness_accounts').set({ revoked_at: new Date() }).execute();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(() => api.close());

type Body<T> = T & ErrorEnvelope;
async function ask<T = object>(browser: TestBrowser, method: string, path: string, body?: object) {
  const answer = await browser.call<Body<T>>(method, path, body, { 'idempotency-key': crypto.randomUUID() });
  answers.push(answer.body);
  return answer;
}
const input = (extra: object = {}) => ({
  harness: 'claude-code',
  mode: 'api_key',
  label: 'Main',
  scope: 'personal',
  credential: `${MARK}-1`,
  ...extra,
});
async function add(browser: TestBrowser, extra: object = {}): Promise<HarnessAccountView> {
  const { status, body } = await ask(browser, 'POST', ACCOUNTS, input(extra));
  expect(status, JSON.stringify(body)).toBe(201);
  return HarnessAccountView.strict().parse(body);
}
const labels = async (browser: TestBrowser) =>
  (await ask<{ items: HarnessAccountView[] }>(browser, 'GET', ACCOUNTS)).body.items.map(({ label }) => label);
const start = (browser: TestBrowser, extra: object = {}) =>
  ask<Session>(browser, 'POST', `${ORG}/sessions`, {
    projectId: api.acme.projectId,
    harness: 'claude-code',
    ...extra,
  });

describe('harness accounts', () => {
  it('are personal or shared, and only admins manage shared ones', async () => {
    const shared = await add(admin, { scope: 'organization', label: 'Team' });
    expect(shared).toMatchObject({ scope: 'organization', status: 'active', credential: { version: 1 } });
    const own = await add(member, { label: 'Mine' });
    await add(admin, { label: 'Theirs' });

    expect(await labels(member)).toEqual(['Mine', 'Team']);
    expect(await labels(admin)).toEqual(['Theirs', 'Team']);
    expect((await ask(viewer, 'GET', ACCOUNTS)).status).toBe(403);
    expect((await ask(viewer, 'POST', ACCOUNTS, input())).status).toBe(403);
    expect((await ask(member, 'POST', ACCOUNTS, input({ scope: 'organization' }))).status).toBe(403);

    const change = (browser: TestBrowser, id: string, org = 'acme') =>
      Promise.all([
        ask(browser, 'POST', `/api/v1/orgs/${org}/harness-accounts/${id}/rotate`, {
          credential: `${MARK}-x`,
        }),
        ask(browser, 'DELETE', `/api/v1/orgs/${org}/harness-accounts/${id}`),
      ]).then((both) => both.map(({ status }) => status));
    expect(await change(member, shared.id)).toEqual([403, 403]);
    // Not even an admin learns that someone else's personal account exists.
    expect(await change(admin, own.id)).toEqual([404, 404]);
    expect(await change(admin, shared.id, 'globex')).toEqual([404, 404]);
    expect(await labels(member)).toEqual(['Mine', 'Team']);
  });

  it('are rotated and removed', async () => {
    const account = await add(member);
    const path = `${ACCOUNTS}/${account.id}`;
    const rotated = await ask<HarnessAccountView>(member, 'POST', `${path}/rotate`, {
      credential: `${MARK}-2`,
    });
    expect(rotated.body.credential.version).toBe(2);
    expect(rotated.body.credential.rotatedAt).not.toBeNull();
    expect(rotated.body.credential.fingerprint).not.toBe(account.credential.fingerprint);

    expect((await ask(member, 'DELETE', path)).body).toMatchObject({ status: 'revoked' });
    expect((await ask(member, 'DELETE', path)).status).toBe(200);
    expect((await ask(member, 'POST', `${path}/rotate`, { credential: `${MARK}-3` })).status).toBe(404);
    expect(await labels(member)).toEqual([]);
    const secret = await api.db.owner
      .selectFrom('harness_accounts as a')
      .innerJoin('secrets as s', 's.id', 'a.secret_id')
      .select('s.ciphertext')
      .where('a.id', '=', account.id)
      .executeTakeFirstOrThrow();
    expect(secret.ciphertext).toHaveLength(0);
    // The label is free again.
    await add(member);
    expect((await ask(member, 'POST', ACCOUNTS, input())).body.error.code).toBe('conflict');
  });

  it('refuse a credential of the wrong form, and a shared subscription', async () => {
    const codex = { harness: 'codex', mode: 'subscription_stored' };
    const wrong = await ask(member, 'POST', ACCOUNTS, input({ ...codex, credential: `${MARK}-no-json` }));
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.details).toMatchObject({ fields: [{ path: 'credential' }] });
    const stored = await add(member, { ...codex, credential: `${AUTH_JSON}\n` });
    expect(stored.mode).toBe('subscription_stored');
    const shared = await ask(
      admin,
      'POST',
      ACCOUNTS,
      input({ ...codex, credential: AUTH_JSON, scope: 'organization' }),
    );
    expect(shared.body.error.code).toBe('auth_mode_not_allowed');
  });
});

describe('harnesses', () => {
  const view = async (browser: TestBrowser, kind: HarnessKind) => {
    const { body } = await ask<{ items: unknown[] }>(browser, 'GET', `${ORG}/harnesses`);
    const items = body.items.map((item) => HarnessView.strict().parse(item));
    return items.find((item) => item.kind === kind);
  };

  it('say what the caller can use', async () => {
    const shared = await add(admin, { scope: 'organization', label: 'Team' });
    const own = await add(member, { label: 'Mine' });
    expect(await view(member, 'claude-code')).toEqual({
      kind: 'claude-code',
      enabled: true,
      requiresAccount: true,
      signIn: false,
      liveApproval: true,
      authModes: [
        { mode: 'api_key', enabled: true, reason: null },
        { mode: 'subscription_stored', enabled: true, reason: null },
      ],
      accounts: [
        { id: own.id, label: 'Mine', scope: 'personal', mode: 'api_key' },
        { id: shared.id, label: 'Team', scope: 'organization', mode: 'api_key' },
      ],
    });
    expect(await view(member, 'fake')).toMatchObject({ enabled: true, requiresAccount: false });
    expect(await view(member, 'antigravity')).toMatchObject({ enabled: false, liveApproval: true });
    expect((await view(viewer, 'claude-code'))?.accounts).toEqual([]);
  });
});

describe('sessions with a harness account', () => {
  it('take the named account, else the own one, else the shared one', async () => {
    const none = await start(member);
    expect(none.status).toBe(422);
    expect(none.body.error.code).toBe('harness_account_required');

    const shared = await add(admin, { scope: 'organization', label: 'Team' });
    expect((await start(member)).body.harnessAccountId).toBe(shared.id);
    const own = await add(member, { label: 'Mine' });
    expect((await start(member)).body.harnessAccountId).toBe(own.id);
    expect((await start(member, { harnessAccountId: shared.id })).body.harnessAccountId).toBe(shared.id);
    expect((await start(member, { harness: 'fake' })).body.harnessAccountId).toBeNull();

    // Someone else's, one for another harness, a removed one, and one of another organization.
    expect((await start(admin, { harnessAccountId: own.id })).status).toBe(404);
    expect((await start(member, { harness: 'codex', harnessAccountId: own.id })).status).toBe(400);
    await ask(member, 'DELETE', `${ACCOUNTS}/${own.id}`);
    expect((await start(member, { harnessAccountId: own.id })).status).toBe(404);
    const elsewhere = await ask<HarnessAccountView>(
      admin,
      'POST',
      '/api/v1/orgs/globex/harness-accounts',
      input({ scope: 'organization' }),
    );
    expect(elsewhere.status).toBe(201);
    expect((await start(admin, { harnessAccountId: elsewhere.body.id })).status).toBe(404);
  });
});

describe('turns with a harness account', () => {
  /** A session with one queued message, and a bare runtime that has just connected. */
  async function running(extra: object = {}, before?: (sessionId: string) => Promise<unknown>) {
    const { body: session } = await start(member, { firstMessage: 'one', ...extra });
    const { machine, token } = await bootMachine(api, session.id);
    await before?.(session.id);
    const client = await RawRuntime.connect(api, token);
    cleanups.push(() => {
      client.drop();
    });
    const { resumeToken } = await client.next('welcome');
    const next = async (body: string) => {
      const { turnId } = await api.post(member, session.id, body);
      await notifyMachine(api, machine);
      return turnId;
    };
    const finish = (turnId: string) => {
      client.event(turnId, 1, { type: 'turn.completed', ok: true, denied: [] });
    };
    return { session, machine, client, next, finish, resumeToken };
  }
  const failure = (turnId: string) =>
    until(async () => {
      const turn = await api.db.owner
        .selectFrom('turns')
        .select(['status', 'error'])
        .where('id', '=', turnId)
        .executeTakeFirstOrThrow();
      return turn.status === 'failed' && turn.error;
    }, 'the turn to fail');
  const failedEvents = (sessionId: string) =>
    api.db.owner
      .selectFrom('events')
      .select(['turn_id', 'payload'])
      .where('session_id', '=', sessionId)
      .where('type', '=', 'turn.failed')
      .execute();

  /** Found by session, not by position: the order of the log depends on the clock of the machine. */
  const usesOf = async (sessionId: string) =>
    (await api.audit()).filter(
      ({ action, detail }) =>
        action === 'secret.resolve' && (detail as { sessionId?: string }).sessionId === sessionId,
    );

  it('get exactly the variable of the account, and nothing of it is written down', async () => {
    const { id } = await add(member, { mode: 'subscription_stored', credential: `${MARK}-oauth` });
    const { session, client } = await running();
    const frame = await client.next('turn.start');
    expect(frame.harness).toBe('claude-code');
    expect(frame.secretEnv).toEqual({ EXAMPLE: DEV, CLAUDE_CODE_OAUTH_TOKEN: `${MARK}-oauth` });

    const uses = await usesOf(session.id);
    expect(uses).toMatchObject([
      {
        outcome: 'ok',
        detail: { purpose: 'turn', sessionId: session.id, turnId: frame.turnId, harnessAccountId: id },
      },
    ]);
    const list = await ask<{ items: HarnessAccountView[] }>(member, 'GET', ACCOUNTS);
    expect(list.body.items[0]?.credential.lastUsedAt).not.toBeNull();
  });

  it('get the content of a login file as it was stored', async () => {
    await add(member, { harness: 'codex', mode: 'subscription_stored', credential: AUTH_JSON });
    const { client } = await running({ harness: 'codex' });
    const { secretEnv } = await client.next('turn.start');
    expect(secretEnv).toEqual({ EXAMPLE: DEV, YOKE_CODEX_AUTH_JSON: AUTH_JSON });
  });

  it('use a rotated credential from the next turn', async () => {
    const { id } = await add(member);
    const { client, next, finish } = await running();
    const first = await client.next('turn.start');
    expect(first.secretEnv['ANTHROPIC_API_KEY']).toBe(`${MARK}-1`);
    await ask(member, 'POST', `${ACCOUNTS}/${id}/rotate`, { credential: `${MARK}-rotated` });
    finish(first.turnId);
    await next('two');
    expect((await client.next('turn.start', 2)).secretEnv['ANTHROPIC_API_KEY']).toBe(`${MARK}-rotated`);
  });

  it('fail with a readable error once the account is removed', async () => {
    const { id } = await add(member);
    const { session, client, next, finish } = await running();
    const { turnId } = await client.next('turn.start');
    await ask(member, 'DELETE', `${ACCOUNTS}/${id}`);
    const waiting = [await next('two'), await next('three')];
    finish(turnId);
    for (const queued of waiting) expect(await failure(queued)).toMatch(/account "Main".*was removed/);
    const events = await failedEvents(session.id);
    expect(events.map(({ turn_id }) => turn_id)).toEqual(waiting);
    expect(client.all('turn.start')).toHaveLength(1);
    const messages = await ask<{ items: Message[] }>(member, 'GET', `${ORG}/sessions/${session.id}/messages`);
    expect(messages.body.items).toHaveLength(3);
  });

  it('are not sent again after a lost connection once the account is removed', async () => {
    const { id } = await add(member);
    const { client, resumeToken } = await running();
    const { turnId } = await client.next('turn.start');
    client.drop();
    await ask(member, 'DELETE', `${ACCOUNTS}/${id}`);
    const again = await RawRuntime.connect(api, resumeToken);
    cleanups.push(() => {
      again.drop();
    });
    // The runtime may have received it before the connection broke.
    expect(await again.next('turn.interrupt')).toEqual({ type: 'turn.interrupt', turnId });
    expect(await failure(turnId)).toMatch(/was removed/);
    expect(again.all('turn.start')).toEqual([]);
  });

  it('fail when the stored credential cannot be read, and say so in the audit log', async () => {
    const { id } = await add(member);
    const { session } = await running({}, () =>
      api.db.owner
        .updateTable('secrets')
        .set({ ciphertext: Buffer.from('damaged and long enough to hold a tag') })
        .where('id', '=', (eb) => eb.selectFrom('harness_accounts').select('secret_id').where('id', '=', id))
        .execute(),
    );
    const [event] = await until(async () => {
      const events = await failedEvents(session.id);
      return events.length > 0 && events;
    }, 'the failure');
    expect(JSON.stringify(event?.payload)).toMatch(/cannot be read/);
    const uses = await usesOf(session.id);
    expect(uses).toMatchObject([{ outcome: 'failed', detail: { reason: 'unreadable' } }]);
  });
});

describe('without stored subscriptions', () => {
  let strict: TestApi;
  beforeAll(async () => {
    strict = await startTestApi({
      env: { YOKE_ENABLED_HARNESSES: 'claude-code', YOKE_ALLOW_STORED_SUBSCRIPTIONS: 'false' },
    });
  });
  afterAll(() => strict.close());

  it('refuses to store or use one', async () => {
    const browser = await strict.browser('member@example.test');
    const subscription = input({ mode: 'subscription_stored' });
    const refused = await ask(browser, 'POST', ACCOUNTS, subscription);
    expect(refused.status).toBe(422);
    expect(refused.body.error).toMatchObject({
      code: 'auth_mode_not_allowed',
      message: expect.stringMatching(/turned off/) as string,
    });
    const { body } = await ask<{ items: HarnessView[] }>(browser, 'GET', `${ORG}/harnesses`);
    expect(body.items.find(({ kind }) => kind === 'claude-code')?.authModes).toEqual([
      { mode: 'api_key', enabled: true, reason: null },
      { mode: 'subscription_stored', enabled: false, reason: expect.stringMatching(/turned off/) as string },
    ]);

    // One that was stored before the setting changed.
    const { body: account } = await ask<HarnessAccountView>(browser, 'POST', ACCOUNTS, input());
    await strict.db.owner
      .updateTable('harness_accounts')
      .set({ mode: 'subscription_stored' })
      .where('id', '=', account.id)
      .execute();
    const session = (extra: object) =>
      ask(browser, 'POST', `${ORG}/sessions`, {
        projectId: strict.acme.projectId,
        harness: 'claude-code',
        ...extra,
      });
    expect((await session({})).body.error.code).toBe('harness_account_required');
    expect((await session({ harnessAccountId: account.id })).body.error.code).toBe('auth_mode_not_allowed');
  });
});

it('never shows or records a credential', async () => {
  const { owner } = api.db;
  const written = await Promise.all([
    owner.selectFrom('audit_log').selectAll().execute(),
    owner.selectFrom('events').selectAll().execute(),
    owner.selectFrom('jobs').selectAll().execute(),
    owner.selectFrom('turns').selectAll().execute(),
    owner.selectFrom('harness_accounts').selectAll().execute(),
    owner.selectFrom('idempotency_keys').selectAll().execute(),
  ]);
  for (const rows of written.slice(0, 5)) expect(rows.length).toBeGreaterThan(0);
  const actions = new Set(written[0].map(({ action }) => action));
  for (const action of ['create', 'rotate', 'revoke']) expect(actions).toContain(`harness_account.${action}`);
  const everything = JSON.stringify([written, answers, api.logs]);
  expect(everything).not.toContain(MARK);
  expect(everything).not.toContain(DEV);
});
