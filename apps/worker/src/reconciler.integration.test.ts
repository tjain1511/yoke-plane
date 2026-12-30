import { randomUUID } from 'node:crypto';
import type { MachineObservation, MachineRef, ProviderContext } from '@yoke/compute-adapters';
import { FakeComputeAdapter } from '@yoke/compute-adapters/testing';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  type TestTenant,
} from '@yoke/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Reconciler } from './controller/reconciler.ts';
import { clockTick } from './controller/clock.ts';
import { ALERT_SECONDS, GRACE_SECONDS, Harness, LIFETIME_SECONDS } from './test-support.ts';

let db: MigratedDatabase;
let acme: TestTenant;
let globex: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme, globex } = await loadTenants(db.owner));
});
afterAll(() => db.drop());
beforeEach(() => resetSessions(db.owner));

const harness = () => new Harness(db.app, acme);
const create = (h: Harness, machineKey: string) =>
  h.adapter.create(h.ctx, { machineKey, lifetimeDeadlineAt: h.clock.now() });
const keys = (h: Harness) => h.adapter.inventory().map(({ ref }) => ref.machineKey);

describe('reconciler (M1-26)', () => {
  it('destroys orphans with our key, but no young one and nothing else', async () => {
    const h = harness();
    const orphan = `${randomUUID()}:1`;
    const foreign = ['someone-elses-machine', randomUUID(), `${randomUUID()}:0`];
    for (const key of [orphan, ...foreign]) await create(h, key);
    const { machine } = await h.runningSession();
    const reconciler = new Reconciler(h.deps);
    await reconciler.tick();
    expect(keys(h)).toContain(orphan);

    h.clock.advance(GRACE_SECONDS);
    await reconciler.tick();
    expect(keys(h).sort()).toEqual([...foreign, machine.machineKey].sort());
    expect(await h.audit('cleanup.orphan_destroyed')).toEqual([
      { machineKey: orphan, profileId: acme.profileId },
    ]);
  });

  it('destroys a machine whose row says it is destroyed', async () => {
    const h = harness();
    const { machine } = await h.runningSession();
    h.clock.advance(LIFETIME_SECONDS);
    await clockTick(h.deps);
    await h.drain();
    await create(h, machine.machineKey);
    h.clock.advance(GRACE_SECONDS);
    await new Reconciler(h.deps).tick();
    expect(keys(h)).toEqual([]);
  });

  it("does not take another tenant's machine for an orphan", async () => {
    const h = harness();
    const other = new Harness(db.app, globex, { adapter: () => h.adapter });
    const { sessionId } = await other.session();
    await other.drain();
    const { machineKey } = await other.machine(sessionId);
    // As if the provider reported it under the wrong profile.
    await h.adapter.destroy(h.ctx, { machineKey, providerId: '' });
    await create(h, machineKey);
    h.clock.advance(GRACE_SECONDS);
    await new Reconciler(h.deps).tick();
    expect(keys(h)).toEqual([machineKey]);
  });

  it('declares a machine lost when the provider no longer has it, and fails its turn', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    const turnId = await h.message(sessionId);
    await h.setTurn(turnId, 'dispatched', 'running');
    await h.adapter.destroy(h.ctx, { machineKey: machine.machineKey, providerId: '' });
    await new Reconciler(h.deps).tick();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'destroyed', failure: 'machine_lost' });
    expect(await h.turn(turnId)).toMatchObject({ status: 'failed', error: 'machine_lost' });
    expect(await h.events(sessionId)).toContainEqual({
      v: 1,
      type: 'turn.failed',
      turnId,
      error: 'machine_lost',
    });
    expect(await h.audit('machine.destroy')).toEqual([expect.objectContaining({ reason: 'machine_lost' })]);
  });

  it('tears down a machine in which nothing runs any more', async () => {
    class Stopped extends FakeComputeAdapter {
      override async get(ctx: ProviderContext, ref: MachineRef): Promise<MachineObservation | null> {
        const machine = await super.get(ctx, ref);
        return machine && { ...machine, state: 'stopped' };
      }
    }
    const h = new Harness(db.app, acme, { adapter: (clock) => new Stopped({ now: () => clock.now() }) });
    const { sessionId } = await h.runningSession();
    await new Reconciler(h.deps).tick();
    expect((await h.machine(sessionId)).status).toBe('destroying');
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'destroyed', failure: 'machine_lost' });
    expect(h.adapter.inventory()).toEqual([]);
  });

  it('retries a teardown nobody works on, and reports one that takes too long once', async () => {
    const h = harness();
    const { sessionId } = await h.runningSession();
    const reconciler = new Reconciler(h.deps);
    h.clock.advance(LIFETIME_SECONDS);
    h.adapter.failNext('destroy', 'timeout-before-effect');
    await clockTick(h.deps);
    await h.drain();
    await db.owner.deleteFrom('jobs').execute();

    for (let round = 0; round < 3; round++) {
      h.adapter.failNext('destroy', 'timeout-before-effect');
      await reconciler.tick();
      await h.drain();
      expect((await h.machine(sessionId)).status).toBe('destroying');
      expect(await h.audit('cleanup.stuck')).toHaveLength(round < 1 ? 0 : 1);
      h.clock.advance(ALERT_SECONDS + 1);
    }
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('destroyed');
    expect(h.adapter.inventory()).toEqual([]);
  });

  it('keeps checking the other machines when one check fails', async () => {
    const h = harness();
    const lost = [await h.runningSession(), await h.runningSession()];
    for (const { machine } of lost) {
      await h.adapter.destroy(h.ctx, { machineKey: machine.machineKey, providerId: '' });
    }
    h.adapter.failNext('get', 'timeout-before-effect');
    await new Reconciler(h.deps).tick();
    const statuses = await Promise.all(
      lost.map(async ({ sessionId }) => (await h.machine(sessionId)).status),
    );
    expect(statuses.sort()).toEqual(['destroyed', 'running']);
  });
});
