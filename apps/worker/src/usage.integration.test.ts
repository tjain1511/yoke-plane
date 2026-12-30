import { appendEvent, withTenant, writeSettings } from '@yoke/db';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  type TestTenant,
} from '@yoke/db/testing';
import { monthOf } from '@yoke/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Reconciler } from './controller/reconciler.ts';
import { beginDestroy, withMachine } from './controller/transitions.ts';
import { GRACE_SECONDS, Harness, IDLE_SECONDS, LIFETIME_SECONDS } from './test-support.ts';

let db: MigratedDatabase;
let acme: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme } = await loadTenants(db.owner));
});
afterAll(() => db.drop());
beforeEach(async () => {
  await resetSessions(db.owner);
  await db.owner.deleteFrom('settings_values').execute();
});

const setBudget = (hours: number) =>
  withTenant(db.app, acme, (trx) =>
    writeSettings(trx, acme, {
      scope: 'organization',
      scopeId: acme.organizationId,
      changes: [{ key: 'budget.monthlyMachineHours', before: null, after: { value: hours, locked: false } }],
      now: new Date(),
    }),
  );
/** Records with their segments as seconds, in order. */
async function records() {
  const rows = await db.owner.selectFrom('usage_records').selectAll().orderBy('started_at').execute();
  const segments = await db.owner.selectFrom('usage_segments').selectAll().orderBy('started_at').execute();
  return rows.map((row) => ({
    session: row.session_id,
    ended: row.ended_at !== null,
    segments: segments
      .filter((segment) => segment.record_id === row.id)
      .map(({ state, started_at, ended_at }) => [
        state,
        ended_at === null ? null : (ended_at.getTime() - started_at.getTime()) / 1000,
      ]),
  }));
}

describe('usage records', () => {
  it('follow a machine through pause, resume and its end', async () => {
    const h = new Harness(db.app, acme);
    const { sessionId } = await h.runningSession();
    h.clock.advance(IDLE_SECONDS);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('paused');
    h.clock.advance(30);
    await h.message(sessionId);
    await h.drain();
    await h.connect(sessionId);
    h.clock.advance(LIFETIME_SECONDS);
    await h.tick();
    expect((await records())[0]).toEqual({
      session: sessionId,
      ended: true,
      segments: [
        ['running', IDLE_SECONDS],
        ['paused', 30],
        ['running', LIFETIME_SECONDS],
      ],
    });
  });

  it('end with a machine that the provider lost', async () => {
    const h = new Harness(db.app, acme);
    const { machine } = await h.runningSession();
    h.clock.advance(GRACE_SECONDS + 1);
    await h.heartbeat();
    for (const { ref } of h.adapter.inventory()) await h.adapter.destroy(h.ctx, ref);
    await new Reconciler(h.deps).tick();
    expect(await records()).toMatchObject([{ session: machine.sessionId, ended: true }]);
  });

  it('are closed by the reconciler when nothing else did', async () => {
    const h = new Harness(db.app, acme);
    await h.runningSession();
    await db.owner
      .updateTable('session_vms')
      .set({ status: 'failed', status_changed_at: h.clock.now() })
      .execute();
    await new Reconciler(h.deps).tick();
    expect(await records()).toMatchObject([{ ended: true, segments: [['running', 0]] }]);
  });
});

describe('the tokens of a turn that the platform ends', () => {
  const used = (inputTokens: number) => ({
    ...{ model: 'm', inputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1 },
    ...{ reasoningTokens: 0, reportedCostMicros: 7 },
  });
  const recorded = () =>
    db.owner
      .selectFrom('turn_model_usage')
      .select(['turn_id', 'input_tokens', 'cost_micros', 'partial'])
      .execute();

  it('are what its harness said last, once, and none for a turn that never ran', async () => {
    const h = new Harness(db.app, acme);
    const { machine, sessionId } = await h.runningSession();
    const turnId = await h.message(sessionId);
    await h.setTurn(turnId, 'dispatched', 'running');
    const queued = await h.message(sessionId);
    for (const tokens of [10, 20]) {
      const modelUsage = [used(tokens)];
      await h.in((trx) =>
        appendEvent(trx, acme, { sessionId, event: { v: 1, type: 'turn.usage', turnId, modelUsage } }),
      );
    }
    for (const reason of ['machine_lost', 'user_ended']) {
      await withMachine(h.deps, acme, machine.id, (trx, current) =>
        beginDestroy(trx, h.deps, acme, current, reason),
      );
    }
    expect(await recorded()).toEqual([{ turn_id: turnId, input_tokens: 20, cost_micros: 7, partial: true }]);
    const ends = (await h.events(sessionId)).filter(({ type }) => type === 'turn.failed');
    expect(ends).toMatchObject([
      { turnId, error: 'machine_lost', cost: { inputTokens: 20, partial: true, billed: false } },
      { turnId: queued },
    ]);
    expect(ends[1]).not.toHaveProperty('cost');
  });
});

describe('the budget', () => {
  it('stops new machines, not running ones, until the month is over', async () => {
    const h = new Harness(db.app, acme);
    const { to } = monthOf(h.clock.now());
    h.clock.advance((to.getTime() - h.clock.now().getTime()) / 1000 + 60);
    const running = await h.runningSession();
    await setBudget(0.05);
    h.clock.advance(180);
    // It is awake already, so its next turn is sent as always.
    await h.message(running.sessionId);
    await h.drain();
    expect((await h.machine(running.sessionId)).status).toBe('running');

    const refused = await h.session();
    await h.drain();
    expect((await h.turn(refused.turnId)).status).toBe('failed');
    expect((await h.events(refused.sessionId)).at(-1)).toMatchObject({
      type: 'turn.failed',
      error: expect.stringContaining('budget_exceeded') as string,
    });
    expect(await h.audit('machine.refused')).toEqual([{ reason: 'budget_exceeded' }]);
    expect(await records()).toHaveLength(1);

    const next = monthOf(h.clock.now()).to;
    h.clock.advance((next.getTime() - h.clock.now().getTime()) / 1000);
    await h.tick();
    const { sessionId } = await h.session();
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('booting');
  });
});

it('ends the turns of somebody who was removed', async () => {
  const h = new Harness(db.app, acme);
  const { machine, sessionId } = await h.runningSession();
  const turnId = await h.message(sessionId);
  await withMachine(h.deps, acme, machine.id, (trx, current) =>
    beginDestroy(trx, h.deps, acme, current, 'user_removed'),
  );
  await h.drain();
  expect(await h.turn(turnId)).toMatchObject({ status: 'cancelled', error: 'user_removed' });
  expect(await h.machine(sessionId)).toMatchObject({ status: 'destroyed', failure: null });
  expect(await h.audit('machine.destroyed')).toEqual([expect.objectContaining({ reason: 'user_removed' })]);
});
