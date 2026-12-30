import { withTenant, writeSettings } from '@yoke/db';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  type TestTenant,
} from '@yoke/db/testing';
import { monthOf } from '@yoke/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, IDLE_SECONDS } from '../test-support.ts';

// Rollout gate 4, the worker's part: messages that were accepted before the budget ran out bring no
// machine either. That records of machine time close is part of every case of gate 5.

let db: MigratedDatabase;
let acme: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme } = await loadTenants(db.owner));
});
afterAll(() => db.drop());

const setBudget = (hours: number) =>
  withTenant(db.app, acme, (trx) =>
    writeSettings(trx, acme, {
      scope: 'organization',
      scopeId: acme.organizationId,
      changes: [{ key: 'budget.monthlyMachineHours', before: null, after: { value: hours, locked: false } }],
      now: new Date(),
    }),
  );
describe('gate 4: the budget', () => {
  it('does not wake a paused machine without hours left, and does with a larger budget', async () => {
    const h = new Harness(db.app, acme);
    const { to } = monthOf(h.clock.now());
    h.clock.advance((to.getTime() - h.clock.now().getTime()) / 1000 + 60);
    const { sessionId } = await h.runningSession();
    h.clock.advance(IDLE_SECONDS);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('paused');

    await setBudget(0.01);
    const refused = await h.message(sessionId);
    await h.drain();
    expect(await h.turn(refused)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('budget_exceeded') as string,
    });
    expect((await h.machine(sessionId)).status).toBe('paused');
    expect(h.calls('resume')).toBe(0);

    await setBudget(10);
    await h.message(sessionId);
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('resuming');
    expect(h.calls('resume')).toBe(1);
  });
});
