import { randomUUID } from 'node:crypto';
import {
  AccountLimits,
  HarnessAccountView,
  page,
  RefreshedLimits,
  SessionUsage,
  type SettingKey,
  UsageReport,
} from '@yoke/contracts';
import { beforeAll, expect, it, onTestFinished } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';

// The prices are those of the whole organization, so nothing else runs at the same time.
const PRICES: SettingKey = 'usage.modelPrices';
const BUDGET: SettingKey = 'budget.monthlyCostMicrosPerUser';
const dollars = (amount: number) => amount * 1_000_000;

let admin: Browser;
let member: Browser;
beforeAll(async () => {
  [admin, member] = await Promise.all([Browser.signIn('admin'), Browser.signIn('member')]);
});

const set = async (by: Browser, scope: 'organization' | 'user', key: SettingKey, change: object) => {
  const body = { scope, changes: [{ key, ...change }] };
  expect(await by.refusal(`${ORG}/settings`, { method: 'PUT', body })).toBe('ok');
};
const setPrices = (change: object) => set(admin, 'organization', PRICES, change);

/** The fake harness needs no login, but takes one, so that both kinds are known offline. */
async function account(
  mode: 'api_key' | 'subscription_stored',
  credential = 'synthetic-credential',
): Promise<HarnessAccountView> {
  const created = await member.post(`${ORG}/harness-accounts`, HarnessAccountView, {
    ...{ harness: 'fake', mode, scope: 'personal' },
    ...{ label: `${mode} ${randomUUID()}`, credential },
  });
  onTestFinished(async () => {
    await member.refusal(`${ORG}/harness-accounts/${created.id}`, { method: 'DELETE' });
  });
  return created;
}
const report = (query: string, by = member) => by.get(`${ORG}/usage?${query}`, UsageReport);
const limitsOf = async ({ id }: HarnessAccountView, by: Browser, query = '') =>
  (await by.get(`${ORG}/harness-accounts/limits${query}`, page(AccountLimits))).items.find(
    (limits) => limits.account.id === id,
  );

it('shows what turns cost with an API key, by account and model, with the prices of the organization', async () => {
  await setPrices({
    value: { 'fake-*': { input: dollars(2), cacheRead: null, cacheWrite: null, output: dollars(10) } },
  });
  onTestFinished(() => setPrices({ clear: true }));
  const key = await account('api_key');
  const conversation = await Conversation.start(member, '/usage 1000000 100000', {
    harnessAccountId: key.id,
  });
  const end = await conversation.turnEnd(await conversation.firstTurn());
  const costs = { billed: true, costMicros: dollars(3), costSource: 'computed' };
  expect(end).toMatchObject({ type: 'turn.completed', cost: costs });
  // This one says itself what it cost, and that counts more than the list.
  await conversation.answer(await conversation.send('hello', { model: 'fake-deep' }));

  const { tokens } = await report('groupBy=account&accountMode=api_key');
  const row = tokens.rows.find((candidate) => candidate.key === key.id);
  expect(row).toMatchObject({
    ...{ label: key.label, turns: 2, listPriceMicros: 0, unpricedTurns: 0 },
    costMicros: dollars(3) + 12_500,
  });
  const byModel = await report('groupBy=model&accountMode=api_key&owner=all', admin);
  expect(byModel.tokens.rows.map((candidate) => candidate.key)).toEqual(
    expect.arrayContaining(['fake-standard', 'fake-deep']),
  );
  const session = await member.get(`${conversation.path}/usage`, SessionUsage);
  expect(session.total).toMatchObject({ turns: 2, costMicros: dollars(3) + 12_500 });
  expect(session.models).toHaveLength(2);
  // An API key has no plan.
  expect(await limitsOf(key, member)).toBeUndefined();
});

it('shows the tokens and the limits of a subscription, and no money', async () => {
  const plan = await account('subscription_stored');
  const conversation = await Conversation.start(member, '/limits 85 40\n/usage 1000 500', {
    harnessAccountId: plan.id,
  });
  const end = await conversation.turnEnd(await conversation.firstTurn());
  expect(end).toMatchObject({ cost: { billed: false, inputTokens: 1000, outputTokens: 500 } });

  const { tokens } = await report('groupBy=account&accountMode=subscription_stored');
  const row = tokens.rows.find((candidate) => candidate.key === plan.id);
  expect(row).toMatchObject({ turns: 1, costMicros: 0, inputTokens: 1000, outputTokens: 500 });

  const limits = await limitsOf(plan, member);
  expect(limits).toMatchObject({ plan: 'fake-plus', lastHit: null });
  expect(limits?.windows.map(({ minutes, usedPercent }) => [minutes, usedPercent])).toEqual([
    [300, 85],
    [10_080, 40],
  ]);
  // Someone else's plan is only for those who may read all usage.
  expect(await limitsOf(plan, admin, '?owner=all')).toMatchObject({ plan: 'fake-plus' });
  expect(await limitsOf(plan, admin)).toBeUndefined();

  const hit = await conversation.send('/limit');
  const failed = await conversation.turnEnd(hit);
  expect(failed).toMatchObject({ type: 'turn.failed', limit: { window: 'five_hour', minutes: 300 } });
  if (failed.type !== 'turn.failed') return;
  expect(failed.error).toMatch(/^The 5-hour usage limit of this account is reached\. It resets on .* UTC\./);
  expect((await limitsOf(plan, member))?.lastHit).toMatchObject({ turnId: hit, minutes: 300 });
});

it('asks for the limits of now when somebody opens them, unless that is turned off', async () => {
  const plan = await account('subscription_stored', 'synthetic-live-61-22');
  const refresh = () => member.post(`${ORG}/harness-accounts/${plan.id}/limits/refresh`, RefreshedLimits);
  const { outcome, limits } = await refresh();
  expect(outcome).toBe('live');
  expect(limits).toMatchObject({ plan: 'fake-plus', source: 'live' });
  expect(limits.windows.map(({ usedPercent }) => usedPercent)).toEqual([61, 22]);
  expect(await limitsOf(plan, member)).toEqual(limits);
  onTestFinished(() => set(member, 'user', 'usage.liveLimits', { clear: true }));
  await set(member, 'user', 'usage.liveLimits', { value: false });
  expect(await refresh()).toEqual({ outcome: 'turned_off', limits });
});

it('stops turns that cost money at the budget of a person, and no others', async () => {
  await setPrices({
    value: { 'fake-*': { input: dollars(2), cacheRead: null, cacheWrite: null, output: dollars(10) } },
  });
  onTestFinished(() => setPrices({ clear: true }));
  const key = await account('api_key');
  const plan = await account('subscription_stored');
  // Other tests of this month may have spent something already.
  const { total } = (await report('groupBy=model&accountMode=api_key')).tokens;
  await set(member, 'user', BUDGET, { value: total.costMicros + dollars(2.4) });
  onTestFinished(() => set(member, 'user', BUDGET, { clear: true }));

  const paid = await Conversation.start(member, '/usage 1000000 0', { harnessAccountId: key.id });
  await paid.turnEnd(await paid.firstTurn());
  const own = async () =>
    (await report('groupBy=model')).costBudgets.find(({ scope }) => scope === 'user') ?? null;
  expect(await own()).toMatchObject({ limitMicros: total.costMicros + dollars(2.4) });
  // The turn that goes over it still ends.
  expect(await paid.turnEnd(await paid.send('/usage 1000000 0'))).toMatchObject({ type: 'turn.completed' });
  expect(await own()).toMatchObject({ level: 'exceeded' });
  const message = { method: 'POST', body: { body: 'hello' }, headers: { 'idempotency-key': randomUUID() } };
  const refused = await member.refusal(`${paid.path}/messages`, message);
  expect(refused).toBe('429 budget_exceeded');

  const free = await Conversation.start(member, 'hello', { harnessAccountId: plan.id });
  expect(await free.turnEnd(await free.firstTurn())).toMatchObject({ type: 'turn.completed' });
});
