import { setTimeout as sleep } from 'node:timers/promises';
import { type Activity, RUNTIME_CONTROL_CHANNEL } from '@yoke/contracts';
import {
  createApproval,
  getApproval,
  listActivities,
  saveActivity,
  setTurnWaiting,
  touchSession,
  withTenant,
} from '@yoke/db';
import {
  createMigratedDatabase,
  listenForTest,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  type TestTenant,
} from '@yoke/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expireApprovals } from './controller/approvals.ts';
import { clockTick } from './controller/clock.ts';
import { markLost, withMachine } from './controller/transitions.ts';
import { enqueue } from './jobs/kinds.ts';
import {
  BOOT_SECONDS,
  Harness,
  type HarnessOptions,
  IDLE_SECONDS,
  LIFETIME_SECONDS,
  SILENCE_SECONDS,
} from './test-support.ts';

let db: MigratedDatabase;
let acme: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme } = await loadTenants(db.owner));
});
afterAll(() => db.drop());
beforeEach(() => resetSessions(db.owner));

const harness = (options?: HarnessOptions) => new Harness(db.app, acme, options);

describe('idle clock (M1-25)', () => {
  it('pauses at the deadline and not before', async () => {
    const h = harness();
    const { sessionId } = await h.runningSession();
    h.clock.advance(IDLE_SECONDS - 1);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('running');
    h.clock.advance(1);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('paused');
    expect(h.adapter.inventory()[0]?.state).toBe('paused');
    expect((await h.statuses(sessionId)).slice(-3)).toEqual(['running', 'pausing', 'paused']);
    expect(await h.audit('machine.paused')).toHaveLength(1);
  });

  it('leaves a working machine alone, also when only its turn says so', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    await h.setWorking(machine.id, true);
    h.clock.advance(IDLE_SECONDS * 2);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('running');

    await h.setWorking(machine.id, false);
    const turnId = await h.message(sessionId);
    await h.setTurn(turnId, 'dispatched', 'running', 'awaiting_approval');
    h.clock.advance(IDLE_SECONDS);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('running');
  });

  it('is postponed by activity, also between the tick and the job', async () => {
    const h = harness();
    const { sessionId } = await h.runningSession();
    h.clock.advance(IDLE_SECONDS - 10);
    await h.in((trx) => touchSession(trx, acme, sessionId, h.clock.now()));
    h.clock.advance(10);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('running');

    h.clock.advance(IDLE_SECONDS - 10);
    await h.heartbeat();
    await clockTick(h.deps);
    await h.in((trx) => touchSession(trx, acme, sessionId, h.clock.now()));
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('running');
    expect(h.calls('pause')).toBe(0);
  });

  it('waits until the values of the session are off the machine, but not for ever', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    const hasValues = (environmentAt: Date | null) =>
      db.owner
        .updateTable('session_vms')
        .set({ environment_at: environmentAt })
        .where('id', '=', machine.id)
        .execute();
    await hasValues(h.clock.now());
    h.clock.advance(IDLE_SECONDS);
    const ticked = h.tick();
    await vi.waitFor(async () => {
      expect((await h.machine(sessionId)).status).toBe('pausing');
    });
    // The runtime has not answered yet.
    await sleep(300);
    expect(h.calls('pause')).toBe(0);
    await hasValues(null);
    await ticked;
    expect((await h.machine(sessionId)).status).toBe('paused');

    const other = await h.runningSession();
    await db.owner
      .updateTable('session_vms')
      .set({ environment_at: h.clock.now() })
      .where('id', '=', other.machine.id)
      .execute();
    h.clock.advance(IDLE_SECONDS);
    await h.tick();
    expect((await h.machine(other.sessionId)).status).toBe('paused');
  }, 30_000);

  it('retries a pause that timed out', async () => {
    const h = harness();
    const { sessionId } = await h.runningSession();
    h.adapter.failNext('pause', 'timeout-after-effect');
    h.clock.advance(IDLE_SECONDS);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('pausing');
    h.clock.advance(5);
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('paused');
  });

  it('destroys a machine that repeatedly fails to pause', async () => {
    const h = harness();
    const { sessionId } = await h.runningSession();
    for (let attempt = 0; attempt < 6; attempt++) h.adapter.failNext('pause', 'reject');
    h.clock.advance(IDLE_SECONDS);
    await h.tick();
    for (let attempt = 0; attempt < 6; attempt++) {
      h.clock.advance(80);
      await h.drain();
    }
    expect(await h.machine(sessionId)).toMatchObject({ status: 'destroyed', failure: 'pause_failed' });
    expect(h.adapter.inventory()).toEqual([]);
  });

  it('destroys instead when the provider cannot pause, and says so', async () => {
    const h = harness({ capabilities: { pause: 'none' } });
    const { sessionId } = await h.runningSession();
    h.clock.advance(IDLE_SECONDS);
    await h.tick();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'destroyed', failure: 'idle_no_pause' });
    expect(await h.events(sessionId)).toContainEqual(
      expect.objectContaining({
        type: 'machine.status',
        machine: expect.objectContaining({ status: 'destroying', failure: 'idle_no_pause' }) as unknown,
      }),
    );
    expect(h.calls('pause')).toBe(0);
    expect(h.adapter.inventory()).toEqual([]);
  });
});

describe('lifetime clock (M1-25)', () => {
  it('destroys a paused machine without resuming it', async () => {
    const h = harness();
    const { sessionId } = await h.runningSession();
    h.clock.advance(IDLE_SECONDS);
    await h.tick();
    h.clock.advance(LIFETIME_SECONDS - IDLE_SECONDS - 1);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('paused');
    h.clock.advance(1);
    await h.tick();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'destroyed', failure: null });
    expect(h.calls('resume')).toBe(0);
    expect(h.adapter.inventory()).toEqual([]);
    expect(await h.audit('machine.destroy')).toEqual([expect.objectContaining({ reason: 'expired' })]);
    expect(await h.audit('machine.destroyed')).toHaveLength(1);
  });

  it('destroys a working machine, interrupts its turn and cancels the one behind it', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    const active = await h.message(sessionId);
    await h.setTurn(active, 'dispatched', 'running');
    const waiting = await h.message(sessionId);
    await h.drain();
    await h.setWorking(machine.id, true);
    h.clock.advance(LIFETIME_SECONDS);
    await h.tick();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'destroyed', working: false });
    expect(await h.turn(active)).toMatchObject({ status: 'interrupted', error: 'machine_expired' });
    expect(await h.turn(waiting)).toMatchObject({ status: 'cancelled', error: 'machine_expired' });
    for (const turnId of [active, waiting]) {
      const interrupted = { v: 1, type: 'turn.interrupted', turnId, reason: 'machine_expired' };
      expect(await h.events(sessionId)).toContainEqual(interrupted);
    }
  });

  it('ends what ran in the machine with it, and says so', async () => {
    const h = harness();
    const { sessionId } = await h.runningSession();
    const turnId = await h.message(sessionId);
    await h.setTurn(turnId, 'dispatched', 'running');
    const activity: Activity = {
      ...{ id: 'c1', turnId, kind: 'background_command', title: 'pnpm dev', detail: 'pnpm dev' },
      ...{ callId: null, parentId: null, reports: 'progress', stoppable: true, stopping: false },
      ...{ status: 'running', ending: null, exitCode: null, result: null, endedAt: null },
      startedAt: h.clock.now().toISOString(),
    };
    await withTenant(db.app, acme, (trx) =>
      saveActivity(trx, acme, { sessionId, activity, now: h.clock.now() }),
    );
    h.clock.advance(LIFETIME_SECONDS);
    await h.tick();
    const activities = await withTenant(db.app, acme, (trx) => listActivities(trx, acme, sessionId));
    const ended = { ...activity, status: 'cancelled', ending: 'machine_ended' };
    expect(activities).toMatchObject([{ ...ended, endedAt: h.clock.now().toISOString() }]);
    // Before the turn's own end, so that nobody sees a turn that is over with something running in it.
    const types = (await h.events(sessionId)).map(({ type }) => type);
    expect(types.indexOf('activity.updated')).toBeGreaterThan(-1);
    expect(types.indexOf('activity.updated')).toBeLessThan(types.indexOf('turn.interrupted'));
  });

  it.each(['expired', 'lost'])(
    'says of a turn that was answered that only its background work ended: %s',
    async (how) => {
      const h = harness();
      const { sessionId, machine } = await h.runningSession();
      const turnId = await h.message(sessionId);
      await h.setTurn(turnId, 'dispatched', 'running');
      await withTenant(db.app, acme, (trx) =>
        setTurnWaiting(trx, acme, { turnId, waitingSince: h.clock.now(), stopped: false }),
      );
      if (how === 'expired') {
        h.clock.advance(LIFETIME_SECONDS);
        await h.tick();
      } else await withMachine(h.deps, acme, machine.id, (trx, now) => markLost(trx, h.deps, acme, now));
      const reason = how === 'expired' ? 'machine_expired' : 'machine_lost';
      expect(await h.turn(turnId)).toMatchObject({ status: 'interrupted', error: reason });
      const ended = { v: 1, type: 'turn.interrupted', turnId, reason, backgroundOnly: true };
      expect(await h.events(sessionId)).toContainEqual(ended);
    },
  );

  it('leaves a message sent after the deadline to the next machine', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    const turnId = await h.message(sessionId);
    await h.drain();
    await db.owner
      .updateTable('turns')
      .set({ created_at: machine.lifetimeDeadlineAt })
      .where('id', '=', turnId)
      .execute();
    h.clock.advance(LIFETIME_SECONDS);
    await h.tick();
    expect((await h.turn(turnId)).status).toBe('queued');
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 2 });
  });

  it('is not moved by activity or by a resume', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    h.clock.advance(IDLE_SECONDS);
    await h.tick();
    const turnId = await h.message(sessionId);
    await h.drain();
    await h.connect(sessionId);
    await h.setTurn(turnId, 'dispatched', 'completed');
    h.clock.advance(LIFETIME_SECONDS - IDLE_SECONDS - 1);
    await h.in((trx) => touchSession(trx, acme, sessionId, h.clock.now()));
    await h.tick();
    expect(await h.machine(sessionId)).toMatchObject({
      status: 'running',
      lifetimeDeadlineAt: machine.lifetimeDeadlineAt,
    });
    h.clock.advance(1);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('destroyed');
  });
});

describe('a runtime that goes silent', () => {
  const silent = { silent: true };

  it('is given up at the limit: its turns fail, its machine is destroyed, and the next message gets a new one', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    const active = await h.message(sessionId);
    await h.setTurn(active, 'dispatched', 'running');
    const waiting = await h.message(sessionId);
    await h.drain();
    await h.setWorking(machine.id, true);
    await h.heartbeat();
    const before = (await h.events(sessionId)).length;

    h.clock.advance(SILENCE_SECONDS - 1);
    await h.tick(silent);
    expect((await h.machine(sessionId)).status).toBe('running');
    expect(await h.events(sessionId)).toHaveLength(before);

    h.clock.advance(1);
    await h.tick(silent);
    expect(await h.machine(sessionId)).toMatchObject({
      status: 'destroyed',
      working: false,
      failure: 'runtime_lost',
    });
    expect(h.adapter.inventory()).toEqual([]);
    for (const id of [active, waiting]) {
      expect(await h.turn(id)).toMatchObject({ status: 'failed', error: 'runtime_lost' });
    }
    expect((await h.events(sessionId)).slice(before)).toMatchObject([
      { type: 'machine.status', machine: { status: 'destroying', working: false, failure: 'runtime_lost' } },
      { type: 'turn.failed', turnId: active, error: 'runtime_lost' },
      { type: 'turn.failed', turnId: waiting, error: 'runtime_lost' },
      { type: 'machine.status', machine: { status: 'destroyed' } },
    ]);
    expect(await h.audit('machine.destroy')).toEqual([expect.objectContaining({ reason: 'runtime_lost' })]);
    expect(await h.audit('machine.destroyed')).toHaveLength(1);

    await h.message(sessionId);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 2 });
  });

  it('is left alone while heartbeats arrive, however long a turn takes', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    await h.setWorking(machine.id, true);
    for (let elapsed = 0; elapsed < SILENCE_SECONDS * 3; elapsed += SILENCE_SECONDS - 1) {
      h.clock.advance(SILENCE_SECONDS - 1);
      await h.tick();
    }
    expect((await h.machine(sessionId)).status).toBe('running');
  });

  it('does not count silence while paused, and starts over after the resume', async () => {
    const h = harness();
    const { sessionId } = await h.runningSession();
    h.clock.advance(IDLE_SECONDS);
    await h.tick();
    h.clock.advance(SILENCE_SECONDS * 3);
    await h.tick(silent);
    expect((await h.machine(sessionId)).status).toBe('paused');

    await h.message(sessionId);
    await h.drain();
    h.clock.advance(BOOT_SECONDS - 1);
    await h.tick(silent);
    expect((await h.machine(sessionId)).status).toBe('resuming');
    await h.connect(sessionId);
    h.clock.advance(SILENCE_SECONDS - 1);
    await h.tick(silent);
    expect((await h.machine(sessionId)).status).toBe('running');
    h.clock.advance(1);
    await h.tick(silent);
    expect(await h.machine(sessionId)).toMatchObject({ status: 'destroyed', failure: 'runtime_lost' });
  });

  it('gets time to come back when the platform itself was down', async () => {
    const h = harness();
    const { sessionId } = await h.runningSession();
    h.clock.advance(SILENCE_SECONDS + 10);
    const restarted = { ...h.deps, startedAt: h.clock.now() };
    await clockTick(restarted);
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('running');
    h.clock.advance(SILENCE_SECONDS);
    await clockTick(restarted);
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('destroyed');
  });
});

describe("the provider's own timer (M2-05)", () => {
  const DAY = 86_400;

  it('is set again in time for a machine that lives longer than it can be set to', async () => {
    // The provider removes any machine 200 seconds after its timer was last set; the lifetime is 600.
    const h = harness({ capabilities: { maxLifetimeSeconds: 200 } });
    const { sessionId, machine } = await h.runningSession();
    await h.setWorking(machine.id, true);
    const start = h.clock.now().getTime();
    const elapsed = () => (h.clock.now().getTime() - start) / 1000;
    while (elapsed() < LIFETIME_SECONDS - 25) {
      h.clock.advance(25);
      // A failed attempt still leaves time for another one.
      if (elapsed() === 150) h.adapter.failNext('rearmBackstop', 'timeout-before-effect');
      await h.tick();
      expect(h.adapter.inventory()).toHaveLength(1);
    }
    // At 150 (failed), 175, 325 and 475, which reaches past the lifetime.
    expect(h.calls('rearmBackstop')).toBe(4);
    expect((await h.machine(sessionId)).status).toBe('running');
    h.clock.advance(25);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('destroyed');

    // The job finds the machine gone and ends.
    const calls = h.calls('rearmBackstop');
    h.clock.advance(DAY);
    await h.drain();
    expect(h.calls('rearmBackstop')).toBe(calls);
    const jobs = db.owner.selectFrom('jobs').select('id').where('kind', '=', 'vm.rearm_backstop');
    expect(await jobs.where('finished_at', 'is', null).execute()).toEqual([]);
  });

  it('is left alone when it reaches past the lifetime or does not exist', async () => {
    for (const maxLifetimeSeconds of [null, DAY]) {
      const h = harness({ capabilities: { maxLifetimeSeconds } });
      await h.runningSession();
    }
    const jobs = db.owner.selectFrom('jobs').select('id').where('kind', '=', 'vm.rearm_backstop');
    expect(await jobs.execute()).toEqual([]);
  });
});

describe('vm.destroy', () => {
  const end = (h: Harness, machineId: string) =>
    h.in((trx) =>
      enqueue(trx, acme, {
        kind: 'vm.destroy',
        key: machineId,
        payload: { machineId, reason: 'user_ended' },
        runAt: h.clock.now(),
      }),
    );

  it('stays destroying until the provider shows nothing', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    h.adapter.failNext('destroy', 'timeout-before-effect');
    await end(h, machine.id);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'destroying', destroyedAt: null });
    expect(h.adapter.inventory()).toHaveLength(1);

    // It is gone now, but the provider does not answer the check.
    h.adapter.failNext('get', 'timeout-before-effect');
    h.clock.advance(5);
    await h.drain();
    expect(h.adapter.inventory()).toEqual([]);
    expect((await h.machine(sessionId)).status).toBe('destroying');

    h.clock.advance(10);
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('destroyed');
    expect((await h.statuses(sessionId)).slice(-2)).toEqual(['destroying', 'destroyed']);
    await end(h, machine.id);
    await h.drain();
    expect(await h.audit('machine.destroyed')).toHaveLength(1);
  });

  it('cancels a queued turn and leaves nothing when the session ends during provisioning', async () => {
    const h = harness();
    const { sessionId, turnId } = await h.session();
    h.adapter.failNext('create', 'timeout-after-effect');
    await h.drain();
    const machine = await h.machine(sessionId);
    expect(machine).toMatchObject({ status: 'provisioning', providerRef: null });
    await end(h, machine.id);
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('destroyed');
    expect((await h.turn(turnId)).status).toBe('cancelled');
    expect(h.adapter.inventory()).toEqual([]);
  });
});

describe('approval expiry', () => {
  it('counts as denied, lets the turn go on and notifies the api', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    const turnId = await h.message(sessionId);
    await h.setTurn(turnId, 'dispatched', 'running', 'awaiting_approval');
    const { record } = await h.in((trx) =>
      createApproval(trx, acme, {
        sessionId,
        turnId,
        callId: 'c1',
        source: 'harness',
        connector: 'shell',
        tool: 'run',
        arguments: {},
        expiresAt: new Date(h.clock.now().getTime() + 30_000),
      }),
    );
    const { id } = record.approval;
    await expireApprovals(h.deps);
    expect((await h.in((trx) => getApproval(trx, acme, id)))?.approval.status).toBe('pending');

    h.clock.advance(30);
    const heard = await listenForTest(db.appUrl, RUNTIME_CONTROL_CHANNEL);
    try {
      await expireApprovals(h.deps);
      await vi.waitFor(() => {
        expect(heard.payloads).toEqual([`${acme.organizationId}:${machine.id}`]);
      });
    } finally {
      await heard.stop();
    }
    expect((await h.in((trx) => getApproval(trx, acme, id)))?.approval.status).toBe('expired');
    expect((await h.events(sessionId)).at(-1)).toMatchObject({
      type: 'approval.resolved',
      turnId,
      approval: { id, status: 'expired' },
    });
    expect((await h.turn(turnId)).status).toBe('running');
    expect(await h.audit('approval.expired')).toHaveLength(1);
  });
});
