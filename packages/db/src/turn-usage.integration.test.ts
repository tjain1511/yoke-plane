import type { HarnessAccountMode, ModelUsage } from '@yoke/contracts';
import type { Cost } from '@yoke/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  countTokenTurns,
  createHarnessAccount,
  createTurn,
  getTurn,
  insertSecret,
  listAccountLimits,
  listTokenUsage,
  recordAccountLimits,
  recordLimitHit,
  recordTurnUsage,
  setTurnAccount,
  sumAccountTokens,
} from './repositories/index.ts';
import type { Trx } from './tenancy.ts';
import { withTenant } from './tenancy.ts';
import {
  createMigratedDatabase,
  createTestSession,
  loadTenants,
  type MigratedDatabase,
  type TestTenant,
} from './testing.ts';
import { newId } from './values.ts';

const day = (date: string) => new Date(`${date}T12:00:00.000Z`);
const now = day('2030-01-10');

let db: MigratedDatabase;
let acme: TestTenant;
let globex: TestTenant;
let sessionId: string;
const inTenant = <T>(tenant: TestTenant, fn: (trx: Trx) => Promise<T>) => withTenant(db.app, tenant, fn);

beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme, globex } = await loadTenants(db.owner));
  ({ sessionId } = await createTestSession(db.app, acme, now));
});
afterAll(() => db.drop());
beforeEach(async () => {
  await db.owner.deleteFrom('turn_model_usage').execute();
  await db.owner.deleteFrom('harness_account_limits').execute();
});

async function account(
  tenant: TestTenant,
  mode: HarnessAccountMode,
  // A subscription is always somebody's own.
  ownerUserId: string = tenant.userId,
): Promise<string> {
  return inTenant(tenant, async (trx) => {
    const secretId = newId();
    const sealed = { keyId: 'k', wrappedKey: Buffer.from('w'), nonce: Buffer.from('n') };
    await insertSecret(trx, tenant, {
      ...{ id: secretId, ownerUserId, kind: 'synthetic', name: secretId, version: 1 },
      ...{ fingerprint: '00000000', sealed: { ...sealed, ciphertext: Buffer.from('x') }, now },
    });
    const input = { ownerUserId, harness: 'fake', mode, label: secretId, secretId, now } as const;
    const created = await createHarnessAccount(trx, tenant, input);
    if (!created.ok) throw new Error(created.error);
    return created.value.id;
  });
}

type Part = ModelUsage & { cost: Cost };
const part = (model: string | null, inputTokens: number, micros: number | null): Part => ({
  ...{ model, inputTokens, cacheReadTokens: 1, cacheWriteTokens: 2, outputTokens: 3, reasoningTokens: 1 },
  reportedCostMicros: micros,
  cost: micros === null ? { micros, source: 'none' } : { micros, source: 'reported' },
});

/** A turn that ended, with what it used. */
const turn = (
  used: { id: string; mode: HarnessAccountMode } | null,
  at: Date,
  ...parts: Part[]
): Promise<string> =>
  inTenant(acme, async (trx) => {
    const { id } = await createTurn(trx, acme, { sessionId, trigger: 'user' });
    await setTurnAccount(trx, acme, { turnId: id, account: used });
    await recordTurnUsage(trx, acme, { turnId: id, parts, now: at });
    return id;
  });

describe('tokens of turns', () => {
  it('stay with the account and the mode of the time, whatever happens to it', async () => {
    const id = await account(acme, 'subscription_stored');
    const turnId = await turn({ id, mode: 'subscription_stored' }, now, part('m', 10, 5));
    const read = () => inTenant(acme, (trx) => getTurn(trx, acme, turnId));
    expect(await read()).toMatchObject({ account: { id, mode: 'subscription_stored' } });
    // Accounts do not change their mode today. If one did, this would not follow.
    await db.owner.updateTable('harness_accounts').set({ mode: 'api_key' }).where('id', '=', id).execute();
    expect(await read()).toMatchObject({ account: { id, mode: 'subscription_stored' } });
    const lines = await inTenant(acme, (trx) => listTokenUsage(trx, acme, 'account', {}));
    expect(lines).toMatchObject([{ key: id, billed: false, costMicros: 5 }]);
  });

  it('are summed by day, model and kind of money, inside the filter', async () => {
    const paid = { id: await account(acme, 'api_key'), mode: 'api_key' } as const;
    const plan = { id: await account(acme, 'subscription_stored'), mode: 'subscription_stored' } as const;
    await turn(paid, day('2030-01-01'), part('m', 10, 5), part('n', 1, null));
    await turn(paid, day('2030-01-01'), part('m', 20, 6));
    await turn(plan, day('2030-01-02'), part('m', 40, 7));
    await turn(null, day('2030-01-03'), part(null, 80, null));

    const list = (filter: Parameters<typeof listTokenUsage>[3]) =>
      inTenant(acme, (trx) => listTokenUsage(trx, acme, 'model', filter));
    expect(await list({})).toMatchObject([
      ...[{ key: 'm', date: '2030-01-01', billed: true, priced: true, inputTokens: 30, costMicros: 11 }],
      ...[{ key: 'n', date: '2030-01-01', billed: true, priced: false, inputTokens: 1, costMicros: 0 }],
      ...[{ key: 'm', date: '2030-01-02', billed: false, inputTokens: 40, costMicros: 7 }],
      ...[{ key: null, model: null, date: '2030-01-03', billed: false, priced: false }],
    ]);
    const period = { from: day('2030-01-02'), to: day('2030-01-03') };
    expect(await list({ period })).toHaveLength(1);
    expect(await list({ accountMode: 'api_key' })).toHaveLength(2);
    expect(await list({ userId: newId() })).toEqual([]);
    expect(await list({ sessionId: newId() })).toEqual([]);

    const counted = await inTenant(acme, (trx) =>
      countTokenTurns(trx, acme, 'model', { unpriced: ['n', null] }),
    );
    // The first turn had two models, and is one turn.
    expect(counted.total).toEqual({ turns: 4, unpricedTurns: 2, partialTurns: 0 });
    expect(Object.fromEntries(counted.groups)).toEqual({
      m: { turns: 3, unpricedTurns: 0, partialTurns: 0 },
      n: { turns: 1, unpricedTurns: 1, partialTurns: 0 },
      null: { turns: 1, unpricedTurns: 1, partialTurns: 0 },
    });
    const sums = await inTenant(acme, (trx) =>
      sumAccountTokens(trx, acme, { accountIds: [paid.id, plan.id], since: day('2030-01-02') }),
    );
    expect([...sums]).toEqual([[plan.id, 46]]);
  });

  it('belong to one organization', async () => {
    await turn(null, now, part('m', 10, 5));
    expect(await inTenant(globex, (trx) => listTokenUsage(trx, globex, 'model', {}))).toEqual([]);
    // Row-level security holds even for a repository that asks for the wrong one.
    expect(await inTenant(globex, (trx) => listTokenUsage(trx, acme, 'model', {}))).toEqual([]);
  });
});

describe('limits of accounts', () => {
  const window = (id: string, usedPercent: number) => ({
    ...{ id, scope: null, minutes: 300, resetsAt: null },
    usedPercent,
  });

  it('are put together over turns, also when two report at once', async () => {
    const id = await account(acme, 'subscription_stored');
    const turnId = await turn(null, now);
    const report = (at: Date, windowId: string, plan: string | null) =>
      inTenant(acme, (trx) =>
        recordAccountLimits(trx, acme, {
          ...{ accountId: id, turnId, now: at },
          limits: { plan, windows: [window(windowId, 10)] },
        }),
      );
    await Promise.all([report(now, 'a', 'plus'), report(now, 'b', null), report(now, 'c', null)]);
    const limit = { window: 'a', minutes: 300, resetsAt: null };
    await inTenant(acme, (trx) => recordLimitHit(trx, acme, { accountId: id, turnId, now, limit }));
    const [found] = (
      await inTenant(acme, (trx) => listAccountLimits(trx, acme, { everybody: false }))
    ).filter(({ account }) => account.id === id);
    expect(found?.windows.map((item) => item.id).sort()).toEqual(['a', 'b', 'c']);
    expect(found).toMatchObject({
      ...{
        plan: 'plus',
        observedAt: now.toISOString(),
        account: { scope: 'personal' },
        owner: { id: acme.userId },
      },
      lastHit: { ...limit, turnId, at: now.toISOString() },
    });
  });

  it('are listed for the accounts one may use, or for all, and never for a key', async () => {
    const own = await account(acme, 'subscription_stored');
    const other = await db.owner
      .selectFrom('memberships')
      .select('user_id')
      .where('organization_id', '=', acme.organizationId)
      .where('user_id', '<>', acme.userId)
      .executeTakeFirstOrThrow();
    const theirs = await account(acme, 'subscription_stored', other.user_id);
    const key = await account(acme, 'api_key');
    const list = async (tenant: TestTenant, everybody: boolean) =>
      (await inTenant(tenant, (trx) => listAccountLimits(trx, tenant, { everybody }))).map(
        ({ account }) => account.id,
      );
    const mine = await list(acme, false);
    expect(mine).toContain(own);
    expect(mine).not.toContain(theirs);
    expect(await list(acme, true)).toEqual(expect.arrayContaining([own, theirs]));
    expect(await list(acme, true)).not.toContain(key);
    expect(await list(globex, true)).toEqual([]);
  });
});
