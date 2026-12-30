import {
  AccountLimits,
  type HarnessAccountMode,
  type HarnessAccountView,
  type HarnessEvent,
  SessionUsage,
  UsageReport,
} from '@yoke/contracts';
import { pngImage } from '@yoke/testing/images';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, currentMachine, notifyMachine, RawRuntime, startRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const PRICES = 'usage.modelPrices';
const TOTAL = 'budget.monthlyCostMicros';
const PER_PROJECT = 'budget.monthlyCostMicrosPerProject';
const PER_USER = 'budget.monthlyCostMicrosPerUser';
/** What `fake-standard` uses in the first turn of a session, at 2 and 10 dollars for a million. */
const FIRST_TURN_MICROS = 1_000 * 2 + 200 * 10;
const price = (input: number, output: number) => ({
  ...{ input: input * 1_000_000, cacheRead: null, cacheWrite: null, output: output * 1_000_000 },
});

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
let viewer: TestBrowser;
const cleanups: (() => unknown)[] = [];

beforeAll(async () => {
  api = await startTestApi();
  [admin, member, member2, viewer] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
    api.browser('member2@example.test'),
    api.browser('viewer@example.test'),
  ]);
});
beforeEach(async () => {
  const { owner } = api.db;
  await owner.deleteFrom('settings_values').execute();
  await owner.deleteFrom('turn_model_usage').execute();
  await owner.deleteFrom('harness_account_limits').execute();
  await owner.updateTable('harness_accounts').set({ revoked_at: new Date() }).execute();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(() => api.close());

const setPrices = async (value: object) => {
  const changes = [{ key: PRICES, value }];
  const { status, body } = await admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes });
  expect(status, JSON.stringify(body)).toBe(200);
};

const change = (browser: TestBrowser, scope: string, key: string, value: number | null, scopeId?: string) =>
  browser.call<{ error?: { code: string } }>('PUT', `${ORG}/settings`, {
    ...{ scope, changes: [{ key, value }] },
    ...(scopeId !== undefined && { scopeId }),
  });
const setBudget = async (...args: Parameters<typeof change>) => {
  const { status, body } = await change(...args);
  expect(status, JSON.stringify(body)).toBe(200);
};

async function addAccount(
  browser: TestBrowser,
  mode: HarnessAccountMode,
  extra: object = {},
): Promise<string> {
  const { status, body } = await browser.call<HarnessAccountView>('POST', `${ORG}/harness-accounts`, {
    ...{ harness: 'fake', mode, label: `${mode}-${crypto.randomUUID()}`, scope: 'personal' },
    ...{ credential: 'synthetic-credential', ...extra },
  });
  expect(status, JSON.stringify(body)).toBe(201);
  return body.id;
}

/** Runs turns one after the other in a session with a real runtime and the fake harness. */
async function session(
  browser: TestBrowser,
  harnessAccountId: string | null,
  model?: string,
  /** The person stops each turn as soon as it has such an event. */
  { stopWhen }: { stopWhen?: string } = {},
) {
  const { id } = await api.createSession(browser, {
    ...(harnessAccountId !== null && { harnessAccountId }),
    ...(model !== undefined && { model }),
  });
  const { token } = await bootMachine(api, id);
  const client = await startRuntime(api, token);
  cleanups.push(client.stop);
  const say = async (text: string) => {
    const { turnId } = await api.post(browser, id, text);
    await notifyMachine(api, await currentMachine(api, id));
    if (stopWhen !== undefined) {
      await until(
        () =>
          api.db.owner
            .selectFrom('events')
            .select('seq')
            .where('turn_id', '=', turnId)
            .where('type', '=', stopWhen)
            .executeTakeFirst(),
        `an event ${stopWhen}`,
      );
      const stopped = await browser.call('POST', `${ORG}/sessions/${id}/turns/${turnId}/interrupt`, {});
      expect(stopped.status).toBeLessThan(300);
    }
    return until(async () => {
      const events = await api.db.owner
        .selectFrom('events')
        .select('payload')
        .where('turn_id', '=', turnId)
        .where('type', 'in', ['turn.completed', 'turn.failed', 'turn.interrupted'])
        .execute();
      return events[0]?.payload;
    }, 'the turn to end');
  };
  return { id, say };
}

const report = async (browser: TestBrowser, query = ''): Promise<UsageReport> => {
  // The clock of the tests stands still, and a period ends before its last moment.
  api.clock.advance(1);
  const { status, body } = await browser.get(`${ORG}/usage?${query}`);
  expect(status, JSON.stringify(body)).toBe(200);
  return UsageReport.strict().parse(body);
};
const limitsOf = async (browser: TestBrowser, query = '') => {
  const { status, body } = await browser.get<{ items: unknown[] }>(`${ORG}/harness-accounts/limits?${query}`);
  return {
    status,
    items: status === 200 ? body.items.map((item) => AccountLimits.strict().parse(item)) : [],
  };
};

describe('the cost of turns', () => {
  it('is money with an API key, and only a comparison with a subscription', async () => {
    await setPrices({ 'fake-*': price(2, 10) });
    const key = await addAccount(member, 'api_key');
    const plan = await addAccount(member, 'subscription_stored');
    const paid = await session(member, key);
    expect(await paid.say('hello')).toMatchObject({
      type: 'turn.completed',
      cost: { billed: true, costMicros: FIRST_TURN_MICROS, costSource: 'computed', inputTokens: 1_000 },
    });
    // The model says itself what it costs.
    const deep = await session(member, plan, 'fake-deep');
    expect(await deep.say('hello')).toMatchObject({
      cost: { billed: false, costMicros: 12_500, costSource: 'reported' },
    });

    const { rows, tokens } = await report(member, 'groupBy=account');
    expect(rows).toEqual([]);
    expect(tokens.total).toMatchObject({
      ...{ turns: 2, costMicros: FIRST_TURN_MICROS, listPriceMicros: 12_500, unpricedTurns: 0 },
      inputTokens: 2_000,
    });
    const byKey = new Map(tokens.rows.map((row) => [row.key, row]));
    expect(byKey.get(key)).toMatchObject({ costMicros: FIRST_TURN_MICROS, listPriceMicros: 0 });
    expect(byKey.get(key)?.label).toMatch(/^api_key-/);
    expect(byKey.get(plan)).toMatchObject({ costMicros: 0, listPriceMicros: 12_500 });
    expect(tokens.days).toHaveLength(2);
    expect(tokens.days[0]).toMatchObject({ tokens: 1_200 });

    const onlyKeys = await report(member, 'groupBy=model&accountMode=api_key');
    expect(onlyKeys.tokens.rows).toMatchObject([{ key: 'fake-standard', label: 'fake-standard', turns: 1 }]);
    // Machines are still there when grouped by something that has them.
    expect((await report(member, 'groupBy=user')).tokens.rows).toHaveLength(1);
  });

  it('stays as it was when prices change, and is filled in once there is one', async () => {
    const { say, id } = await session(member, await addAccount(member, 'api_key'));
    expect(await say('hello')).toMatchObject({ cost: { costMicros: null, costSource: 'none' } });
    const before = await report(member, 'groupBy=model');
    expect(before.tokens).toMatchObject({
      ...{ total: { costMicros: 0, unpricedTurns: 1 }, unpricedModels: ['fake-standard'] },
      rows: [{ unpricedTurns: 1 }],
    });

    await setPrices({ 'fake-standard': price(2, 10) });
    const after = await report(member, 'groupBy=model');
    expect(after.tokens).toMatchObject({
      ...{ total: { costMicros: FIRST_TURN_MICROS, unpricedTurns: 0 }, unpricedModels: [] },
    });
    expect(await say('/usage 1000000 0')).toMatchObject({ cost: { costSource: 'computed' } });
    const second = 2_000_000 + 4_000 * 2;
    await setPrices({ 'fake-standard': price(100, 100) });
    const { body } = await member.get(`${ORG}/sessions/${id}/usage`);
    // The first turn has had no price until now. The second one keeps its own.
    expect(SessionUsage.strict().parse(body)).toMatchObject({
      total: { turns: 2, costMicros: 120_000 + second },
      models: [{ key: 'fake-standard' }],
    });
  });

  it('counts turns that failed, and none without an account as money', async () => {
    await setPrices({ 'fake-standard': price(2, 10) });
    const { say } = await session(member, null);
    expect(await say('/fail on purpose')).toMatchObject({
      type: 'turn.failed',
      cost: { billed: false, costMicros: FIRST_TURN_MICROS },
    });
    const { tokens } = await report(member, 'groupBy=account');
    expect(tokens.rows).toMatchObject([{ key: null, label: null, costMicros: 0, turns: 1 }]);
  });

  it('of a turn that was cut off is what its harness said on the way', async () => {
    await setPrices({ 'fake-standard': price(2, 10) });
    const { say } = await session(member, await addAccount(member, 'api_key'), undefined, {
      stopWhen: 'turn.usage',
    });
    expect(await say('/using 1000000 100000\n/slow 30')).toMatchObject({
      ...{ type: 'turn.interrupted', reason: 'user' },
      cost: { billed: true, costMicros: 3_000_000, inputTokens: 1_000_000, partial: true },
    });
    const { tokens } = await report(member, 'groupBy=model');
    expect(tokens.total).toMatchObject({ turns: 1, partialTurns: 1, costMicros: 3_000_000 });
  });

  it('is counted once, whether the final report comes, and also when it comes too late', async () => {
    const { id } = await api.createSession(member);
    const { token } = await bootMachine(api, id);
    const raw = await RawRuntime.connect(api, token);
    cleanups.push(() => {
      raw.drop();
    });
    const used = (inputTokens: number) => [
      {
        ...{ model: 'fake-standard', inputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 },
        ...{ outputTokens: 1, reasoningTokens: 0, reportedCostMicros: 5 },
      },
    ];
    const send = async (count: number) => {
      const { turnId } = await api.post(member, id, 'hello');
      await notifyMachine(api, await currentMachine(api, id));
      await raw.next('turn.start', count);
      raw.event(turnId, 1, { type: 'usage.reported', modelUsage: used(10) });
      raw.event(turnId, 2, { type: 'usage.reported', modelUsage: used(20) });
      return turnId;
    };
    const recorded = (turnId: string) =>
      api.db.owner
        .selectFrom('turn_model_usage')
        .select(['input_tokens', 'partial'])
        .where('turn_id', '=', turnId)
        .execute();
    const acked = (turnId: string, seq: number) =>
      until(
        () => raw.all('turn.ack').some((ack) => ack.turnId === turnId && ack.throughSeq === seq) || undefined,
        `event ${String(seq)} to be stored`,
      );
    const reported = await send(1);
    const end: HarnessEvent = { type: 'turn.completed', ok: true, denied: [], modelUsage: used(30) };
    raw.event(reported, 3, end);
    await acked(reported, 3);
    expect(await recorded(reported)).toEqual([{ input_tokens: 30, partial: false }]);

    const silent = await send(2);
    raw.event(silent, 3, { type: 'turn.failed', error: 'the CLI ended without a result' });
    await acked(silent, 3);
    // The turn is over, so this is dropped.
    raw.event(silent, 4, end);
    await acked(silent, 4);
    expect(await recorded(silent)).toEqual([{ input_tokens: 20, partial: true }]);
  });

  it('is shown to its owner, and with `usage.read` to others', async () => {
    const { say, id } = await session(member, null);
    await say('hello');
    expect((await report(member2)).tokens.total.turns).toBe(0);
    expect((await report(admin)).tokens.total.turns).toBe(0);
    expect((await report(admin, 'owner=all')).tokens.total.turns).toBe(1);
    expect((await member2.get(`${ORG}/usage?owner=all`)).status).toBe(403);
    expect((await member2.get(`${ORG}/sessions/${id}/usage`)).status).toBe(404);
    expect((await admin.get(`${ORG}/usage?accountMode=free`)).status).toBe(400);
  });
});

describe('the limits of subscriptions', () => {
  it('are what the last turns reported, for those who may see the account', async () => {
    const plan = await addAccount(member, 'subscription_stored');
    await addAccount(member, 'api_key');
    const { say } = await session(member, plan);
    await say('/limits 42 7');
    const [found, ...others] = (await limitsOf(member)).items;
    expect(others).toEqual([]);
    expect(found).toMatchObject({
      account: { id: plan, harness: 'fake', scope: 'personal' },
      ...{ owner: { email: 'member@example.test' }, plan: 'fake-plus', lastHit: null, counted: [] },
      windows: [
        { id: 'five_hour', usedPercent: 42, minutes: 300 },
        { id: 'seven_day', usedPercent: 7, minutes: 10_080 },
      ],
    });
    expect((await limitsOf(admin)).items).toEqual([]);
    expect((await limitsOf(admin, 'owner=all')).items).toMatchObject([{ account: { id: plan } }]);
    expect((await limitsOf(member2, 'owner=all')).status).toBe(403);
    expect((await limitsOf(viewer)).status).toBe(403);
    expect((await limitsOf(admin, 'owner=me&x=1')).status).toBe(400);
  });

  it('count our own tokens when the harness reports none, and say so', async () => {
    const plan = await addAccount(member, 'subscription_stored');
    const { say } = await session(member, plan);
    await say('hello');
    const [found] = (await limitsOf(member)).items;
    expect(found).toMatchObject({ plan: null, windows: [], observedAt: null });
    expect(found?.counted).toEqual([
      { minutes: 300, tokens: 1_200 },
      { minutes: 10_080, tokens: 1_200 },
    ]);
  });

  it('end a turn with a plain message, and show on the account', async () => {
    const plan = await addAccount(member, 'subscription_stored');
    const { say } = await session(member, plan);
    const ended = await say('/limit');
    expect(ended).toMatchObject({ type: 'turn.failed', limit: { window: 'five_hour', minutes: 300 } });
    expect(ended.type === 'turn.failed' && ended.error).toMatch(
      /^The 5-hour usage limit of this account is reached\. It resets on .+ UTC\./,
    );
    expect((await limitsOf(member)).items).toMatchObject([
      { windows: [{ id: 'five_hour', usedPercent: 100 }], lastHit: { window: 'five_hour' } },
    ]);
  });
});

describe('budgets for money', () => {
  /** $2 for the tokens that the message names, and less than a cent for the rest of the turn. */
  const SPEND = '/usage 1000000 0';
  const post = (browser: TestBrowser, id: string, body = 'hello') =>
    browser.post<{ error?: { code: string; message: string; details: object } }>(
      `${ORG}/sessions/${id}/messages`,
      { body },
    );
  const warnings = async (sessionId: string) => {
    const rows = await api.db.owner
      .selectFrom('events')
      .select('payload')
      .where('session_id', '=', sessionId)
      .where('type', '=', 'budget.warning')
      .orderBy('seq')
      .execute();
    return rows.map(({ payload }) => payload);
  };
  beforeEach(() => setPrices({ 'fake-*': price(2, 10) }));

  it('warn at 80%, and then refuse every turn that costs money, whoever asks', async () => {
    await setBudget(admin, 'organization', TOTAL, 2_400_000);
    const paid = await session(member, await addAccount(member, 'api_key'));
    await paid.say(SPEND);
    expect(await warnings(paid.id)).toMatchObject([{ scope: 'organization', level: 'warning', percent: 83 }]);
    const { costBudgets } = await report(admin);
    expect(costBudgets).toMatchObject([
      { scope: 'organization', label: null, limitMicros: 2_400_000, level: 'warning', unpricedTurns: 0 },
    ]);
    // What everybody spent is not for members.
    expect((await report(member)).costBudgets).toEqual([]);

    // The one that goes over the budget still ends.
    expect(await paid.say(SPEND)).toMatchObject({ type: 'turn.completed' });
    expect(await warnings(paid.id)).toMatchObject([{ level: 'warning' }, { level: 'exceeded' }]);

    const refused = await post(member, paid.id);
    expect(refused.status).toBe(429);
    expect(refused.body.error).toMatchObject({
      code: 'budget_exceeded',
      message: expect.stringMatching(
        /^the cost budget of the organization is used up.* resets on 1 /,
      ) as string,
      details: { setting: TOTAL, scope: 'organization', budget: 'organization', limit: 2_400_000 },
    });
    const start = (browser: TestBrowser, harnessAccountId: string) =>
      browser.post<{ error?: { code: string } }>(`${ORG}/sessions`, {
        ...{ projectId: api.acme.projectId, harness: 'fake', firstMessage: 'hello', harnessAccountId },
      });
    const other = await start(member2, await addAccount(member2, 'api_key'));
    expect([other.status, other.body.error?.code]).toEqual([429, 'budget_exceeded']);
    // An image without a text starts a turn too.
    const uploaded = await member.fetch('POST', `${ORG}/attachments?name=a.png`, pngImage(2, 2));
    const { id: imageId } = (await uploaded.json()) as { id: string };
    const withImage = await member.post<{ error?: { code: string } }>(`${ORG}/sessions`, {
      ...{ projectId: api.acme.projectId, harness: 'fake', attachmentIds: [imageId] },
      harnessAccountId: await addAccount(member, 'api_key'),
    });
    expect([withImage.status, withImage.body.error?.code]).toEqual([429, 'budget_exceeded']);

    // A plan costs the same however much it is used.
    expect((await start(member, await addAccount(member, 'subscription_stored'))).status).toBe(201);
    await setBudget(admin, 'organization', TOTAL, 100_000_000);
    expect((await post(member, paid.id)).status).toBe(202);
  });

  it('let no message through that was accepted before the budget ran out', async () => {
    await setBudget(admin, 'organization', TOTAL, 2_000_000);
    const accountId = await addAccount(member, 'api_key');
    const { id } = await api.createSession(member, { harnessAccountId: accountId });
    const waiting = await api.createSession(member, { harnessAccountId: accountId });
    // All of them find the whole budget left.
    const answers = await Promise.all([
      ...Array.from({ length: 4 }, () => post(member, id, SPEND)),
      post(member, waiting.id),
    ]);
    expect(answers.map(({ status }) => status)).toEqual(Array.from({ length: 5 }, () => 202));
    const run = async (sessionId: string) => {
      const { token } = await bootMachine(api, sessionId);
      cleanups.push((await startRuntime(api, token)).stop);
      return until(async () => {
        const turns = await api.db.owner
          .selectFrom('turns')
          .select(['status', 'error'])
          .where('session_id', '=', sessionId)
          .orderBy('id')
          .execute();
        return turns.every(({ status }) => status === 'completed' || status === 'failed') ? turns : undefined;
      }, 'the turns to end');
    };
    const refusal = {
      status: 'failed',
      error: expect.stringMatching(/^The turn did not start: .*\(budget_exceeded\)$/) as string,
    };
    expect(await run(id)).toEqual([{ status: 'completed', error: null }, refusal, refusal, refusal]);
    expect(await run(waiting.id)).toEqual([refusal]);
    expect((await report(member)).tokens.total.turns).toBe(1);
    const audited = (await api.audit()).filter(({ action }) => action === 'turn.refused');
    expect(audited).toHaveLength(4);
    expect(audited[0]).toMatchObject({ outcome: 'denied', detail: { setting: TOTAL } });
    // However many ask at once.
    const late = await Promise.all(Array.from({ length: 8 }, () => post(member, id)));
    expect(late.map(({ status }) => status)).toEqual(Array.from({ length: 8 }, () => 429));
  });

  it('of a project and of a person count only theirs', async () => {
    await setBudget(admin, 'project', PER_PROJECT, 1_000_000, api.acme.projectId);
    const key = await addAccount(member, 'api_key');
    const paid = await session(member, key);
    await paid.say(SPEND);
    expect((await post(member, paid.id)).body.error?.details).toMatchObject({ budget: 'project' });
    expect((await report(admin)).costBudgets).toMatchObject([
      { scope: 'project', id: api.acme.projectId, limitMicros: 1_000_000, level: 'exceeded' },
    ]);

    await setBudget(admin, 'project', PER_PROJECT, null, api.acme.projectId);
    await setBudget(admin, 'organization', PER_USER, 3_000_000);
    expect((await post(member, paid.id)).status).toBe(202);
    // People can have less, never more.
    const more = await change(member, 'user', PER_USER, 4_000_000);
    expect([more.status, more.body.error?.code]).toEqual([422, 'not_allowed_by_policy']);
    await setBudget(member, 'user', PER_USER, 1_500_000);
    const refused = await post(member, paid.id);
    expect(refused.body.error).toMatchObject({
      message: expect.stringMatching(/^your cost budget is used up/) as string,
      details: { budget: 'user', scope: 'user' },
    });
    expect((await report(member)).costBudgets).toMatchObject([{ scope: 'user', level: 'exceeded' }]);
    const other = await session(member2, await addAccount(member2, 'api_key'));
    expect(await other.say('hello')).toMatchObject({ type: 'turn.completed' });
  });

  it('name the turns whose cost nobody knows', async () => {
    await setPrices({ other: price(1, 1) });
    await setBudget(admin, 'organization', TOTAL, 1_000);
    const paid = await session(member, await addAccount(member, 'api_key'));
    await paid.say('hello');
    expect((await report(admin)).costBudgets).toMatchObject([
      { usedMicros: 0, level: 'ok', unpricedTurns: 1 },
    ]);
    expect((await post(member, paid.id)).status).toBe(202);
  });

  it('start anew with the month', async () => {
    await setBudget(admin, 'organization', TOTAL, 1_000);
    const paid = await session(member, await addAccount(member, 'api_key'));
    await paid.say('hello');
    expect((await post(member, paid.id)).status).toBe(429);
    const now = api.clock.now();
    const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
    api.clock.advance((next - now.getTime()) / 1_000 + 60);
    const again = await api.browser('member@example.test');
    expect((await post(again, paid.id)).status).toBe(202);
  });
});
