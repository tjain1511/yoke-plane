import { AccountPoolView, type ErrorEnvelope, type HarnessAccountView, type Session } from '@yoke/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, notifyMachine, RawRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const POOLS = `${ORG}/harness-account-pools`;

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let viewer: TestBrowser;
const cleanups: (() => unknown)[] = [];
beforeAll(async () => {
  api = await startTestApi({ env: { YOKE_ENABLED_HARNESSES: 'fake,claude-code,codex' } });
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
  viewer = await api.browser('viewer@example.test');
  await api.db.owner
    .updateTable('memberships')
    .set({ role: 'admin' })
    .where('organization_id', '=', api.globex.organizationId)
    .where('user_id', '=', api.acme.userId)
    .execute();
});
beforeEach(async () => {
  // Earlier sessions must not count against the limits.
  await api.db.owner.updateTable('turns').set({ status: 'cancelled' }).execute();
  await api.db.owner
    .updateTable('session_vms')
    .set({ status: 'destroyed', destroyed_at: new Date() })
    .execute();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(() => api.close());

let labels = 0;
async function account(extra: object = {}, browser = admin, org = 'acme'): Promise<string> {
  const { status, body } = await browser.post<HarnessAccountView>(`/api/v1/orgs/${org}/harness-accounts`, {
    harness: 'claude-code',
    mode: 'api_key',
    scope: 'organization',
    label: `Account ${String(++labels)}`,
    credential: 'synthetic-pool-credential',
    ...extra,
  });
  expect(status, JSON.stringify(body)).toBe(201);
  return body.id;
}
const poolInput = (accountIds: string[], extra: object = {}) => ({
  name: `Pool ${crypto.randomUUID()}`,
  harness: 'claude-code',
  accountIds,
  ...extra,
});
async function pool(accountIds: string[], extra: object = {}): Promise<AccountPoolView> {
  const { status, body } = await admin.post(POOLS, poolInput(accountIds, extra));
  expect(status, JSON.stringify(body)).toBe(201);
  return AccountPoolView.strict().parse(body);
}
const start = (harnessAccountPoolId: string, extra: object = {}, key?: string) =>
  member.post<Session & ErrorEnvelope>(
    `${ORG}/sessions`,
    {
      projectId: api.acme.projectId,
      harness: 'claude-code',
      firstMessage: 'hello',
      harnessAccountPoolId,
      ...extra,
    },
    key,
  );
const chosen = async (poolId: string) => {
  const { status, body } = await start(poolId);
  expect(status, JSON.stringify(body)).toBe(201);
  expect(body.harnessAccountPoolId).toBe(poolId);
  return body.harnessAccountId;
};
const sessions = async () =>
  Number(
    (
      await api.db.owner
        .selectFrom('sessions')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .executeTakeFirstOrThrow()
    ).n,
  );
const statuses = async (poolId: string) =>
  (await admin.get<AccountPoolView>(`${POOLS}/${poolId}`)).body.accounts.map(({ status }) => status);

describe('managing pools', () => {
  it('is for admins, and members can see and use them', async () => {
    const { id } = await pool([await account()]);
    expect((await member.post(POOLS, poolInput([]))).status).toBe(403);
    expect((await member.call('PATCH', `${POOLS}/${id}`, { name: 'x' })).status).toBe(403);
    expect((await member.call('DELETE', `${POOLS}/${id}`)).status).toBe(403);
    expect((await viewer.get(POOLS)).status).toBe(403);
    expect((await member.get<{ items: AccountPoolView[] }>(POOLS)).body.items.map((p) => p.id)).toContain(id);
    expect((await admin.get(`/api/v1/orgs/globex/harness-account-pools/${id}`)).status).toBe(404);
  });

  it('takes only shared accounts with an API key, for its harness', async () => {
    const own = await account({ scope: 'personal' }, member);
    const adminsOwn = await account({ scope: 'personal' });
    const codex = await account({ harness: 'codex' });
    const elsewhere = await account({}, admin, 'globex');
    for (const [accountId, status] of [
      [own, 404],
      [adminsOwn, 404],
      [elsewhere, 404],
      [codex, 400],
    ] as const) {
      expect((await admin.post(POOLS, poolInput([accountId]))).status).toBe(status);
    }
    // The database refuses another organization's account too.
    const { id } = await pool([]);
    await expect(
      api.db.owner
        .insertInto('harness_account_pool_members')
        .values({
          organization_id: api.acme.organizationId,
          pool_id: id,
          account_id: elsewhere,
          harness: 'claude-code',
        })
        .execute(),
    ).rejects.toThrow(/foreign key/);
  });

  it('changes and removes a pool, and a name is there once', async () => {
    const [a, b] = [await account(), await account()];
    const one = await pool([a], { name: 'Night shift' });
    expect((await admin.post(POOLS, poolInput([], { name: 'Night shift' }))).body.error.code).toBe(
      'conflict',
    );
    const changed = await admin.call<AccountPoolView>('PATCH', `${POOLS}/${one.id}`, {
      accountIds: [b],
      maxSessionsPerAccount: 2,
    });
    expect(changed.body).toMatchObject({ maxSessionsPerAccount: 2, accounts: [{ id: b }] });
    expect((await admin.call('DELETE', `${POOLS}/${one.id}`)).status).toBe(204);
    expect((await start(one.id)).status).toBe(404);
    await pool([], { name: 'Night shift' });
  });
});

describe('choosing an account', () => {
  it('takes turns, also for requests at the same time, and a retry changes nothing', async () => {
    const accounts = [await account(), await account()];
    const { id } = await pool(accounts);
    const keys = Array.from({ length: 6 }, () => crypto.randomUUID());
    const make = () => Promise.all(keys.map((key) => start(id, {}, key)));
    const first = await make();
    const given = first.map(({ body }) => body.harnessAccountId);
    expect(given.filter((one) => one === accounts[0])).toHaveLength(3);
    expect(given.filter((one) => one === accounts[1])).toHaveLength(3);

    const before = await admin.get<AccountPoolView>(`${POOLS}/${id}`);
    const again = await make();
    expect(again.map(({ body }) => [body.id, body.harnessAccountId])).toEqual(
      first.map(({ body }) => [body.id, body.harnessAccountId]),
    );
    expect((await admin.get<AccountPoolView>(`${POOLS}/${id}`)).body).toEqual(before.body);
  });

  it('respects the limit of sessions for each account', async () => {
    const [a, b] = [await account(), await account()];
    const { id } = await pool([a, b], { maxSessionsPerAccount: 1 });
    expect(new Set([await chosen(id), await chosen(id)])).toEqual(new Set([a, b]));
    const refused = await start(id);
    expect(refused.status).toBe(429);
    expect(refused.body.error).toMatchObject({
      code: 'account_pool_exhausted',
      details: { poolId: id, busy: 2, cooling: 0, revoked: 0 },
    });
    expect(await statuses(id)).toEqual(['busy', 'busy']);
  });

  it('refuses when the pool has none left, and never takes another account', async () => {
    const pooled = await account();
    // All of these would do for a session that names no pool.
    await account({ scope: 'personal' }, member);
    await account();
    const { id } = await pool([pooled]);
    const empty = await pool([]);
    await admin.call('DELETE', `${ORG}/harness-accounts/${pooled}`);
    const before = await sessions();
    for (const poolId of [id, empty.id]) {
      const { status, body } = await start(poolId);
      expect(status).toBe(429);
      expect(body.error.code).toBe('account_pool_exhausted');
    }
    expect(await sessions()).toBe(before);
    // It works again with an account that does.
    const fresh = await account();
    await admin.call('PATCH', `${POOLS}/${id}`, { accountIds: [pooled, fresh] });
    expect(await statuses(id)).toEqual(expect.arrayContaining(['revoked', 'ready']));
    expect(await chosen(id)).toBe(fresh);
  });

  it('refuses a pool together with an account, or for another harness', async () => {
    const one = await account();
    const { id } = await pool([one]);
    expect((await start(id, { harnessAccountId: one })).status).toBe(400);
    expect((await start(id, { harness: 'codex' })).status).toBe(400);
  });
});

describe('an account that fails', () => {
  /** Runs one turn on an account of the pool, with this error or none. */
  async function turn(poolId: string, error?: string, resetsAt?: Date): Promise<string> {
    const { body: session } = await start(poolId);
    const { machine, token } = await bootMachine(api, session.id);
    const client = await RawRuntime.connect(api, token);
    cleanups.push(() => {
      client.drop();
    });
    await notifyMachine(api, machine);
    const { turnId } = await client.next('turn.start');
    client.event(
      turnId,
      1,
      error === undefined
        ? { type: 'turn.completed', ok: true, denied: [] }
        : {
            ...{ type: 'turn.failed', error },
            ...(resetsAt && { limit: { window: 'w', minutes: 300, resetsAt: resetsAt.toISOString() } }),
          },
    );
    await until(async () => {
      const row = await api.db.owner
        .selectFrom('turns')
        .select('status')
        .where('id', '=', turnId)
        .executeTakeFirstOrThrow();
      return ['completed', 'failed'].includes(row.status);
    }, 'the turn to end');
    return session.harnessAccountId ?? '';
  }
  const retryAfter = async (poolId: string) => {
    const { body } = await start(poolId);
    return body.error.details?.['retryAfterSeconds'];
  };

  it('rests, longer each time, and comes back', async () => {
    const { id } = await pool([await account()]);
    await turn(id, 'API Error: 429 Too Many Requests');
    expect(await statuses(id)).toEqual(['cooling']);
    expect(await retryAfter(id)).toBe(60);
    api.clock.advance(61);
    await turn(id, 'API Error: 429 Too Many Requests');
    expect(await retryAfter(id)).toBe(120);
    api.clock.advance(121);
    // A turn that works starts the count again.
    await turn(id);
    await turn(id, 'API Error: 429 Too Many Requests');
    expect(await retryAfter(id)).toBe(60);
    const entries = (await api.audit()).filter(({ action }) => action === 'harness_account.cooling');
    expect(entries.at(-1)?.detail).toMatchObject({ reason: 'rate_limit', failures: 1 });
  });

  it('rests until its limit resets, shows it, and is given out again after that', async () => {
    const [a, b] = [await account(), await account()];
    const { id } = await pool([a, b]);
    const in2Hours = new Date(api.clock.now().getTime() + 7_200_000);
    const spent = await turn(id, 'You are out', in2Hours);
    const other = spent === a ? b : a;
    const until = new Date(in2Hours.getTime() + 60_000).toISOString();
    const view = (await admin.get<AccountPoolView>(`${POOLS}/${id}`)).body.accounts;
    expect(view.find((one) => one.id === spent)).toMatchObject({
      ...{ status: 'cooling', coolingUntil: until, coolingReason: 'rate_limit' },
    });
    const list = await member.get<{ items: HarnessAccountView[] }>(`${ORG}/harness-accounts`);
    const rests = new Map(list.body.items.map((item) => [item.id, item.rest]));
    expect(rests.get(spent)).toEqual({ until, reason: 'rate_limit' });
    expect(rests.get(other)).toBeNull();
    expect([await chosen(id), await chosen(id)]).toEqual([other, other]);
    const entry = (await api.audit()).findLast(({ action }) => action === 'harness_account.cooling');
    expect(entry?.detail).toMatchObject({ until, resetsAt: in2Hours.toISOString() });

    // One minute doubled would have been over long ago.
    api.clock.advance(7_200);
    expect(await chosen(id)).toBe(other);
    api.clock.advance(61);
    expect(await statuses(id)).toEqual(['ready', 'ready']);
    expect(await chosen(id)).toBe(spent);
  });

  it('rests longer when a second turn knows when the limit resets', async () => {
    const { id } = await pool([await account()], { maxSessionsPerAccount: 5 });
    const open = await Promise.all([start(id), start(id)]);
    const clients = [];
    for (const { body } of open) {
      const { machine, token } = await bootMachine(api, body.id);
      const client = await RawRuntime.connect(api, token);
      cleanups.push(() => {
        client.drop();
      });
      await notifyMachine(api, machine);
      clients.push({ client, turnId: (await client.next('turn.start')).turnId });
    }
    const resetsAt = new Date(api.clock.now().getTime() + 3_600_000).toISOString();
    for (const [index, { client, turnId }] of clients.entries()) {
      const limit = { window: null, minutes: null, resetsAt: index === 0 ? null : resetsAt };
      client.event(turnId, 1, { type: 'turn.failed', error: 'You are out', limit });
      await client.next('turn.ack');
    }
    expect(await retryAfter(id)).toBe(3_660);
  });

  it('is skipped while others work, and a new key ends its rest', async () => {
    const [a, b] = [await account(), await account()];
    const { id } = await pool([a, b]);
    const bad = await turn(id, 'authentication_error: invalid x-api-key');
    const good = bad === a ? b : a;
    expect([await chosen(id), await chosen(id)]).toEqual([good, good]);
    await admin.post(`${ORG}/harness-accounts/${bad}/rotate`, { credential: 'synthetic-pool-credential-2' });
    expect(await statuses(id)).toEqual(['ready', 'ready']);
    expect(await chosen(id)).toBe(bad);
  });

  it('is not blamed for what the agent did', async () => {
    const { id } = await pool([await account()]);
    await turn(id, 'the tests failed: expected 401 to be 200');
    expect(await statuses(id)).toEqual(['ready']);
  });
});
