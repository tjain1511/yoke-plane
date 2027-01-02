import { ComputeTimeoutError } from '@yoke/compute-adapters';
import { hideSession, lockDeletableSession } from '@yoke/db';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  type TestTenant,
} from '@yoke/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Reconciler } from './controller/reconciler.ts';
import { enqueue } from './jobs/kinds.ts';
import { ALERT_SECONDS, Harness, IDLE_SECONDS } from './test-support.ts';

let db: MigratedDatabase;
let acme: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme } = await loadTenants(db.owner));
});
afterAll(() => db.drop());
beforeEach(() => resetSessions(db.owner));

/** What the api does when somebody deletes a session. */
const remove = (h: Harness, sessionId: string, { withJob = true } = {}) =>
  h.in(async (trx) => {
    const now = h.clock.now();
    await hideSession(trx, acme, { sessionId, status: 'deleting', now });
    if (!withJob) return;
    await enqueue(trx, acme, { kind: 'session.delete', key: sessionId, payload: { sessionId }, runAt: now });
  });
const statusOf = async (h: Harness, sessionId: string) =>
  (await h.in((trx) => lockDeletableSession(trx, acme, sessionId)))?.status;
/** Lets the deletion look again. */
async function wait(h: Harness, seconds = 60) {
  h.clock.advance(seconds);
  await h.drain();
}
const contentOf = async (sessionId: string) => {
  const counts = await Promise.all(
    (['messages', 'events'] as const).map((table) =>
      db.owner.selectFrom(table).select('id').where('session_id', '=', sessionId).execute(),
    ),
  );
  return counts.flat().length;
};

describe('session.delete', () => {
  it('destroys a running machine before the content goes, and keeps what it cost', async () => {
    const h = new Harness(db.app, acme);
    const { sessionId, machine } = await h.runningSession();
    const turnId = await h.message(sessionId);
    await h.setTurn(turnId, 'dispatched', 'running');
    await remove(h, sessionId);
    await h.drain();
    await wait(h);
    expect(h.adapter.inventory()).toEqual([]);
    expect(await statusOf(h, sessionId)).toBe('deleted');
    expect(await contentOf(sessionId)).toBe(0);
    expect((await h.turn(turnId)).status).toBe('interrupted');
    expect(await h.machine(sessionId)).toMatchObject({ id: machine.id, status: 'destroyed' });
    const usage = await db.owner.selectFrom('usage_records').select('ended_at').execute();
    expect(usage).toHaveLength(1);
    expect(usage[0]?.ended_at).not.toBeNull();
    expect(await h.audit('session.deleted')).toHaveLength(1);
    expect(await h.audit('machine.destroy')).toMatchObject([{ reason: 'session_deleted' }]);

    // Done is done, however often it is asked for.
    await h.in((trx) =>
      enqueue(trx, acme, {
        ...{ kind: 'session.delete', key: sessionId, payload: { sessionId }, runAt: h.clock.now() },
      }),
    );
    await h.drain();
    expect(await h.audit('session.deleted')).toHaveLength(1);
  });

  it('takes a paused machine, one that is still being made, one that failed, and none', async () => {
    const h = new Harness(db.app, acme);
    const { sessionId: paused } = await h.runningSession();
    h.clock.advance(IDLE_SECONDS);
    await h.tick();
    expect((await h.machine(paused)).status).toBe('paused');

    h.adapter.failNext('create', 'reject');
    const { sessionId: failed } = await h.session();
    await h.drain();
    expect((await h.machine(failed)).status).toBe('failed');

    h.adapter.failNext('create', 'timeout-after-effect');
    const { sessionId: made } = await h.session();
    await h.drain();
    expect((await h.machine(made)).status).toBe('provisioning');
    const { sessionId: none, turnId } = await h.session();

    for (const sessionId of [paused, failed, made, none]) await remove(h, sessionId);
    await h.drain();
    await wait(h);
    for (const sessionId of [paused, failed, made, none]) {
      expect(await statusOf(h, sessionId)).toBe('deleted');
      expect(await contentOf(sessionId)).toBe(0);
    }
    expect((await h.turn(turnId)).status).toBe('cancelled');
    expect(h.adapter.inventory()).toEqual([]);
  });

  it('waits for a provider that fails, says so, and lets the others go on', async () => {
    const h = new Harness(db.app, acme);
    const { sessionId: stuck, machine } = await h.runningSession();
    const { sessionId: fine } = await h.runningSession();
    const destroy = h.adapter.destroy.bind(h.adapter);
    let isDown = true;
    h.adapter.destroy = (ctx, ref) =>
      isDown && ref.machineKey === machine.machineKey
        ? Promise.reject(new ComputeTimeoutError('synthetic: no answer'))
        : destroy(ctx, ref);
    await remove(h, stuck);
    await remove(h, fine);
    await h.drain();
    for (let round = 0; round < 5; round++) await wait(h);
    expect(await statusOf(h, fine)).toBe('deleted');
    expect(h.adapter.inventory()).toHaveLength(1);
    expect((await h.machine(stuck)).status).toBe('destroying');
    expect(await statusOf(h, stuck)).toBe('deleting');
    expect(await contentOf(stuck)).toBeGreaterThan(0);

    h.clock.advance(ALERT_SECONDS);
    await new Reconciler(h.deps).tick();
    expect(await h.audit('cleanup.stuck')).toMatchObject([{ sessionId: stuck }]);

    isDown = false;
    for (let round = 0; round < 3; round++) await wait(h, 3_600);
    expect(await statusOf(h, stuck)).toBe('deleted');
    expect(h.adapter.inventory()).toEqual([]);
  });

  it('goes on after its job was lost', async () => {
    const h = new Harness(db.app, acme);
    const { sessionId } = await h.runningSession();
    await remove(h, sessionId, { withJob: false });
    await h.drain();
    expect(await statusOf(h, sessionId)).toBe('deleting');
    await new Reconciler(h.deps).tick();
    await h.drain();
    await wait(h);
    expect(await statusOf(h, sessionId)).toBe('deleted');
  });

  it('leaves no machine behind that the provider finished after the session was deleted', async () => {
    const h = new Harness(db.app, acme);
    const { sessionId } = await h.session();
    const create = h.adapter.create.bind(h.adapter);
    h.adapter.create = async (...args) => {
      const ref = await create(...args);
      await remove(h, sessionId);
      return ref;
    };
    await h.drain();
    await wait(h);
    expect(h.adapter.inventory()).toEqual([]);
    expect(await statusOf(h, sessionId)).toBe('deleted');
  });
});
