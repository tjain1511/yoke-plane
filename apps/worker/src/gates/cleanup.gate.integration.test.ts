import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ComputeAdapter,
  ComputeTimeoutError,
  getComputeAdapter,
  type MachineObservation,
} from '@yoke/compute-adapters';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  type TestTenant,
} from '@yoke/db/testing';
import { type Fault, injectFaults } from '@yoke/testing/faults';
import { gateReport } from '@yoke/testing/report';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { clockTick } from '../controller/clock.ts';
import { Reconciler } from '../controller/reconciler.ts';
import { createHandlers } from '../jobs/handlers.ts';
import type { JobKind } from '../jobs/kinds.ts';
import { JobRunner } from '../jobs/runner.ts';
import { ALERT_SECONDS, GRACE_SECONDS, Harness, IDLE_SECONDS, LIFETIME_SECONDS } from '../test-support.ts';

// Rollout gate 5. Whatever fails between the platform and a provider, no machine is left alive past
// its deadline, none is made twice, and no session is stuck. The machines are processes of the local
// provider; faults are injected around its adapter. A worker is killed by letting one of its calls
// hang for ever and never waiting for it again, which is all that a dead process leaves behind: the
// lease of its job. Time is the platform's clock, which the tests move.

/** The bounds of this gate, in seconds of the platform's clock. */
const CONVERGE_WITHIN = 300;
const GONE_WITHIN = 180;
const STEP_SECONDS = 10;
const LEASE_SECONDS = 60;

const report = gateReport('Gate 5: injected failure | observed outcome');
let db: MigratedDatabase;
let acme: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme } = await loadTenants(db.owner));
});
afterAll(async () => {
  await db.drop();
  report.print();
});
beforeEach(() => resetSessions(db.owner));

const lost = (): Error => new ComputeTimeoutError('synthetic: no answer');
const LOSE_ANSWER: Fault = { kind: 'lose-answer', error: lost };
const FAIL: Fault = { kind: 'fail', error: lost };

/** A provider with faults, and a platform on it. Ends without a process left, or the test fails. */
async function world(run: (w: World) => Promise<void>, pauseKeeps: 'memory' | 'disk' = 'memory') {
  const baseDir = await mkdtemp(join(tmpdir(), 'yoke-gate-'));
  const adapter = getComputeAdapter('local', {
    local: { baseDir, pauseKeeps, killGraceMs: 500, runtimeCommand: ['sleep', '600'] },
  });
  const w = new World(adapter);
  try {
    await run(w);
    // A call that a dead worker still had open must do no harm when it ends at last.
    if (w.provider.releaseAll() + w.steps.releaseAll() > 0) {
      await w.dead;
      await w.converge();
    }
    await w.expire();
    expect(w.provider.pending(), 'faults that never happened').toBe(0);
  } finally {
    for await (const { ref } of adapter.list(w.h.ctx)) await adapter.destroy(w.h.ctx, ref);
    await rm(baseDir, { recursive: true, force: true });
  }
}

class World {
  readonly h = new Harness(db.app, acme);
  readonly provider;
  /** Passed by every job of the worker that dies, after its work and before that is recorded. */
  readonly steps = injectFaults({ finished: () => Promise.resolve() });
  readonly reconciler: Reconciler;
  dead: Promise<unknown> = Promise.resolve();
  readonly #adapter: ComputeAdapter;

  constructor(adapter: ComputeAdapter) {
    this.#adapter = adapter;
    this.provider = injectFaults<ComputeAdapter>(adapter, { streams: ['list'] });
    this.h.deps.adapterFor = () => this.provider.proxy;
    this.reconciler = new Reconciler(this.h.deps);
  }

  /** What exists at the provider, asked behind the back of the faults. */
  async inventory(): Promise<MachineObservation[]> {
    const found: MachineObservation[] = [];
    for await (const machine of this.#adapter.list(this.h.ctx)) found.push(machine);
    return found;
  }
  keys = async (): Promise<string[]> => (await this.inventory()).map(({ ref }) => ref.machineKey).sort();
  rows = () => db.owner.selectFrom('session_vms').selectAll().orderBy('generation').execute();

  /** Runs due jobs in a worker until one of its calls hangs, and forgets that worker. */
  async killDuring(kind: JobKind): Promise<void> {
    const handlers = createHandlers(this.h.deps);
    const { run, ...rest } = handlers[kind];
    const runner = new JobRunner({
      db: db.app,
      clock: this.h.clock,
      log: this.h.deps.log,
      workerId: 'doomed',
      concurrency: 5,
      leaseSeconds: LEASE_SECONDS,
      handlers: {
        ...handlers,
        [kind]: {
          ...rest,
          run: async (job: Parameters<typeof run>[0]) => {
            const outcome = await run(job);
            await this.steps.proxy.finished();
            return outcome;
          },
        },
      },
    });
    const hung = Promise.race([this.provider.waitForHang(), this.steps.waitForHang()]).then(() => true);
    for (let round = 0; round < 5; round++) {
      await runner.tick();
      this.dead = runner.settled();
      if (await Promise.race([hung, this.dead.then(() => false)])) return;
    }
    throw new Error(`the worker finished ${kind} without meeting the fault`);
  }

  /** What the api does: a runtime that was started connects, and its turns run. */
  async #api(): Promise<void> {
    const running = new Set(
      (await this.inventory()).filter(({ state }) => state === 'running').map(({ ref }) => ref.machineKey),
    );
    for (const row of await this.rows()) {
      const up = running.has(`${row.session_id}:${String(row.generation)}`);
      if (up && ['booting', 'resuming'].includes(row.status)) await this.h.connect(row.session_id);
      const { status } = await this.h.machine(row.session_id);
      if (status !== 'running') continue;
      for (const { id } of await this.#turns(row.session_id)) {
        await this.h.setTurn(id, 'dispatched', 'running', 'completed');
      }
    }
  }
  #turns = (sessionId?: string) => {
    const query = db.owner
      .selectFrom('turns')
      .select('id')
      .where('status', 'in', ['queued', 'dispatched', 'running']);
    return (sessionId === undefined ? query : query.where('session_id', '=', sessionId))
      .orderBy('id')
      .execute();
  };

  async #settled(): Promise<boolean> {
    if ((await this.#turns()).length > 0) return false;
    const rows = await this.rows();
    const live = rows.filter(({ status }) => ['running', 'paused'].includes(status));
    const over = rows.filter(({ status }) => ['destroyed', 'failed'].includes(status));
    if (live.length + over.length < rows.length) return false;
    const expected = live.map((row) => `${row.session_id}:${String(row.generation)}`).sort();
    return JSON.stringify(expected) === JSON.stringify(await this.keys());
  }

  /** One round of everything that a surviving worker does by itself, and of the api. */
  async round(): Promise<void> {
    await this.h.heartbeat();
    await clockTick(this.h.deps);
    await this.reconciler.tick();
    await this.h.drain();
    await this.#api();
  }
  /** Lets a surviving worker run until nothing is left to do. Returns how long that took. */
  async converge(within = CONVERGE_WITHIN, { empty = false } = {}): Promise<number> {
    for (let seconds = 0; seconds <= within; seconds += STEP_SECONDS) {
      await this.round();
      if ((await this.#settled()) && !(empty && (await this.keys()).length > 0)) return seconds;
      this.h.clock.advance(STEP_SECONDS);
    }
    const state = JSON.stringify({ rows: await this.rows(), machines: await this.inventory() });
    throw new Error(`not settled within ${String(within)} s: ${state}`);
  }

  /** Lets every machine reach its deadline, and nothing may be left of any soon after. */
  async expire(): Promise<number> {
    const deadlines = (await this.rows()).map((row) => row.lifetime_deadline_at.getTime());
    const wait = Math.max(0, ...deadlines) - this.h.clock.now().getTime();
    if (wait > 0) this.h.clock.advance(wait / 1000);
    const took = await this.converge(GONE_WITHIN, { empty: true });
    for (const row of await this.rows()) expect(['destroyed', 'failed']).toContain(row.status);
    const open = await db.owner
      .selectFrom('usage_segments')
      .select('id')
      .where('ended_at', 'is', null)
      .execute();
    expect(open, 'machine time that is still counted').toEqual([]);
    return took;
  }

  /** Uses up the faults that wait for this operation. */
  async repair(operation: 'create' | 'destroy'): Promise<void> {
    const nothing = { machineKey: 'nothing', providerId: 'nothing', lifetimeDeadlineAt: this.h.clock.now() };
    while (this.provider.pending() > 0) {
      await this.provider.proxy[operation](this.h.ctx, nothing).catch(() => undefined);
    }
    await this.#adapter.destroy(this.h.ctx, nothing);
  }

  /** The session takes another message as if nothing had happened. */
  async expectUsable(sessionId: string): Promise<void> {
    const turnId = await this.h.message(sessionId);
    await this.converge();
    expect(await this.h.turn(turnId)).toMatchObject({ status: 'completed', error: null });
  }
}

const turnOf = async (w: World, turnId: string) => {
  const { status, error } = await w.h.turn(turnId);
  return error === null ? status : `${status}: ${error}`;
};
const generations = async (w: World) =>
  (await w.rows()).map(({ status, failure }) => (failure === null ? status : `${status} (${failure})`));

/** Each brings a session to where the named job is about to run. */
const PREPARE = {
  provision: async (w: World) => w.h.session(),
  start: async (w: World) => {
    const session = await w.h.session();
    const runner = w.h.runner();
    await runner.tick();
    await runner.settled();
    expect((await w.h.machine(session.sessionId)).status).toBe('booting');
    return session;
  },
  pause: async (w: World) => {
    const session = await w.h.runningSession();
    w.h.clock.advance(IDLE_SECONDS);
    await w.h.heartbeat();
    await clockTick(w.h.deps);
    return session;
  },
  resume: async (w: World) => {
    const { sessionId } = await w.h.runningSession();
    w.h.clock.advance(IDLE_SECONDS);
    await w.h.tick();
    expect((await w.h.machine(sessionId)).status).toBe('paused');
    return { sessionId, turnId: await w.h.message(sessionId) };
  },
  destroy: async (w: World) => {
    const session = await w.h.runningSession();
    w.h.clock.advance(LIFETIME_SECONDS);
    await w.h.heartbeat();
    await clockTick(w.h.deps);
    return session;
  },
};
type Work = keyof typeof PREPARE;
const JOB: Record<Work, JobKind> = {
  provision: 'turn.dispatch',
  start: 'vm.start_runtime',
  pause: 'vm.pause',
  resume: 'turn.dispatch',
  destroy: 'vm.destroy',
};
type Operation = 'create' | 'bootstrap' | 'pause' | 'resume' | 'destroy' | 'get';

describe('gate 5: a worker that is killed', { timeout: 60_000 }, () => {
  const steps: [Work, Operation | 'end', 'memory' | 'disk'][] = [
    ['provision', 'create', 'memory'],
    ['provision', 'bootstrap', 'memory'],
    ['provision', 'end', 'memory'],
    ['start', 'bootstrap', 'memory'],
    ['start', 'end', 'memory'],
    ['pause', 'pause', 'memory'],
    ['pause', 'pause', 'disk'],
    ['pause', 'end', 'memory'],
    ['resume', 'resume', 'memory'],
    ['resume', 'end', 'memory'],
    ['resume', 'resume', 'disk'],
    ['resume', 'bootstrap', 'disk'],
    ['resume', 'end', 'disk'],
    ['destroy', 'destroy', 'memory'],
    ['destroy', 'get', 'memory'],
    ['destroy', 'end', 'memory'],
  ];
  interface Case {
    work: Work;
    step: Operation | 'end';
    keeps: 'memory' | 'disk';
    /** Whether the provider did what it was asked for. */
    effect: boolean;
    name: string;
  }
  const cases = steps.flatMap(([work, step, keeps]): Case[] =>
    step === 'end'
      ? [{ work, step, keeps, effect: true, name: `${work} (${keeps}), done but not recorded` }]
      : [false, true].map((effect) => ({
          work,
          step,
          keeps,
          effect,
          name: `${work} (${keeps}), ${effect ? 'after' : 'before'} the provider did "${step}"`,
        })),
  );

  it.each(cases)('$name', ({ work, step, keeps, effect, name }) =>
    world(async (w) => {
      const { sessionId, turnId } = await PREPARE[work](w);
      if (step === 'end') w.steps.inject('finished', { kind: 'hang', effect: false });
      else w.provider.inject(step, { kind: 'hang', effect });
      await w.killDuring(JOB[work]);
      const took = await w.converge();

      const machines = await generations(w);
      expect(machines.filter((status) => !/^(destroyed|failed)/.test(status)).length).toBeLessThanOrEqual(1);
      expect(await turnOf(w, turnId)).toBe('completed');
      report.add(`killed: ${name} | settled after ${String(took)} s; machines: ${machines.join(', ')}`);
      await w.expectUsable(sessionId);
    }, keeps),
  );
});

describe('gate 5: a provider that fails', { timeout: 60_000 }, () => {
  it('finds a machine again whose creation got no answer, and makes no other', () =>
    world(async (w) => {
      const { sessionId, turnId } = await w.h.session();
      w.provider.inject('create', LOSE_ANSWER);
      await w.h.drain();
      const [made, ...others] = await w.inventory();
      expect(others).toEqual([]);
      expect((await w.h.machine(sessionId)).providerRef).toBeNull();
      const took = await w.converge();
      expect(await w.inventory()).toMatchObject([{ ref: made?.ref, createdAt: made?.createdAt }]);
      expect([w.provider.count('create'), w.provider.count('bootstrap')]).toEqual([2, 1]);
      expect(await turnOf(w, turnId)).toBe('completed');
      report.add(
        `create: answer lost | the same machine is used after ${String(took)} s; 1 machine, 2 calls`,
      );
    }));

  it('leaves nothing of a machine whose creation never got an answer', () =>
    world(async (w) => {
      const { sessionId, turnId } = await w.h.session();
      let seconds = 0;
      for (
        ;
        !['destroying', 'destroyed'].includes((await w.rows())[0]?.status ?? '');
        seconds += STEP_SECONDS
      ) {
        expect(seconds).toBeLessThan(CONVERGE_WITHIN);
        while (w.provider.pending() < 3) w.provider.inject('create', LOSE_ANSWER);
        await w.round();
        w.h.clock.advance(STEP_SECONDS);
      }
      await w.repair('create');
      seconds += await w.converge();
      expect(await generations(w)).toEqual(['destroyed (provision_failed)']);
      expect(await w.keys()).toEqual([]);
      expect(await turnOf(w, turnId)).toMatch(/^failed: Could not start a machine/);
      report.add(
        `create: every answer lost | given up and destroyed after ${String(seconds)} s; the turn fails with the reason`,
      );
      await w.expectUsable(sessionId);
    }));

  it.each(['create', 'bootstrap', 'pause', 'destroy'] as const)(
    'takes no harm when "%s" happens twice',
    (op) =>
      world(async (w) => {
        w.provider.inject(op, { kind: 'duplicate' });
        const { sessionId, turnId } = await w.h.session();
        await w.converge();
        expect(await turnOf(w, turnId)).toBe('completed');
        w.h.clock.advance(IDLE_SECONDS);
        await w.converge();
        expect(await generations(w)).toEqual(['paused']);
        expect(await w.keys()).toHaveLength(1);
        await w.expectUsable(sessionId);
        report.add(`${op}: happens twice | one machine, as usual`);
      }),
  );

  it('repeats a teardown until the machine is gone, and reports one that takes too long', () =>
    world(async (w) => {
      const { sessionId } = await PREPARE.destroy(w);
      // Fails until somebody repairs the provider.
      const broken = () => {
        while (w.provider.pending() < 3) w.provider.inject('destroy', FAIL);
      };
      let seconds = 0;
      let reported: number | undefined;
      for (; seconds <= ALERT_SECONDS + 100; seconds += STEP_SECONDS) {
        broken();
        await w.round();
        expect((await w.h.machine(sessionId)).status).toBe('destroying');
        expect(await w.keys()).toHaveLength(1);
        if ((await w.h.audit('cleanup.stuck')).length > 0) reported ??= seconds;
        w.h.clock.advance(STEP_SECONDS);
      }
      expect(reported).toBeGreaterThanOrEqual(ALERT_SECONDS);
      expect(reported).toBeLessThanOrEqual(ALERT_SECONDS + 2 * STEP_SECONDS);
      expect(await w.h.audit('cleanup.stuck')).toHaveLength(1);
      const attempts = w.provider.count('destroy');
      expect(attempts).toBeGreaterThan(4);

      await w.repair('destroy');
      const took = await w.converge(700);
      expect(await w.keys()).toEqual([]);
      report.add(
        `destroy: fails for ${String(seconds)} s | ${String(attempts)} attempts, reported once after ${String(reported)} s, gone ${String(took)} s after the provider recovered`,
      );
    }));

  it('does not believe a teardown that changed nothing', () =>
    world(async (w) => {
      const { sessionId } = await PREPARE.destroy(w);
      const { machineKey } = await w.h.machine(sessionId);
      // The provider says yes and keeps the machine.
      w.provider.inject('destroy', { kind: 'ignore' });
      w.provider.inject('destroy', { kind: 'ignore' });
      await w.h.drain();
      expect((await w.h.machine(sessionId)).status).toBe('destroying');
      expect(await w.keys()).toEqual([machineKey]);
      const took = await w.converge();
      expect(await generations(w)).toEqual(['destroyed']);
      report.add(`destroy: accepted without effect, twice | stays destroying, gone after ${String(took)} s`);
    }));

  it('destroys machines the database does not know, after the grace period and not before', () =>
    world(async (w) => {
      const { sessionId } = await w.h.runningSession();
      const unknown = `${randomUUID()}:1`;
      const foreign = 'somebody-elses-machine';
      const request = { lifetimeDeadlineAt: w.h.clock.now() };
      for (const machineKey of [unknown, foreign]) {
        await w.provider.proxy.create(w.h.ctx, { ...request, machineKey });
      }
      // The provider's time of creation is real, so this is a second or so short of the period.
      w.h.clock.advance(GRACE_SECONDS - 5);
      await w.round();
      expect(await w.keys()).toContain(unknown);
      w.h.clock.advance(6);
      await w.round();
      const { machineKey } = await w.h.machine(sessionId);
      expect(await w.keys()).toEqual([machineKey, foreign].sort());
      expect(await w.h.audit('cleanup.orphan_destroyed')).toMatchObject([{ machineKey: unknown }]);
      await w.provider.proxy.destroy(w.h.ctx, { machineKey: foreign, providerId: foreign });
      report.add(
        `a machine of ours that no row knows | destroyed after ${String(GRACE_SECONDS)} s, not before; others untouched`,
      );
    }));

  it.each(['booting', 'running', 'paused'] as const)('gives up a machine that is lost while %s', (status) =>
    world(async (w) => {
      const { sessionId } = status === 'booting' ? await w.h.session() : await w.h.runningSession();
      if (status === 'booting') await w.h.drain();
      if (status === 'paused') {
        w.h.clock.advance(IDLE_SECONDS);
        await w.h.tick();
      }
      const machine = await w.h.machine(sessionId);
      expect(machine.status).toBe(status);
      const [there] = await w.inventory();
      if (!there) throw new Error('no machine');
      await w.provider.proxy.destroy(w.h.ctx, there.ref);
      const took = await w.converge();
      expect((await generations(w))[0]).toBe('destroyed (machine_lost)');
      report.add(`lost at the provider while ${status} | machine_lost after ${String(took)} s`);
      await w.expectUsable(sessionId);
    }),
  );

  it('takes no machine for lost or unknown while the provider does not answer', () =>
    world(async (w) => {
      const { sessionId } = await w.h.runningSession();
      for (let round = 0; round < 4; round++) {
        w.provider.inject('get', FAIL);
        w.provider.inject('list', FAIL);
        w.h.clock.advance(STEP_SECONDS);
        await w.round();
        expect((await w.h.machine(sessionId)).status).toBe('running');
      }
      expect(await w.keys()).toHaveLength(1);
      report.add('get and list: no answer for 40 s | nothing is given up or destroyed');
    }));
});

describe('gate 5: two workers with the same job', { timeout: 60_000 }, () => {
  const work: [Work, Operation, 'memory' | 'disk'][] = [
    ['provision', 'create', 'memory'],
    ['provision', 'bootstrap', 'memory'],
    ['pause', 'pause', 'memory'],
    ['resume', 'resume', 'memory'],
    ['resume', 'bootstrap', 'disk'],
    ['destroy', 'destroy', 'memory'],
  ];

  it.each(work)('ask for %s once: %s (%s)', (name, operation, keeps) =>
    world(async (w) => {
      await PREPARE[name](w);
      const before = w.provider.count(operation);
      const workers = ['w1', 'w2', 'w3'].map((id) => w.h.runner(id));
      // Again for the jobs that a job adds.
      let claimed: number[];
      do {
        claimed = await Promise.all(workers.map((worker) => worker.tick()));
        await Promise.all(workers.map((worker) => worker.settled()));
      } while (claimed.some((count) => count > 0));
      expect(w.provider.count(operation) - before).toBe(1);
      await w.converge();
      report.add(`3 workers at once: ${name} | "${operation}" is called once`);
    }, keeps),
  );

  it.each(work)('have the effect once when the lease of one ran out: %s, %s (%s)', (name, operation, keeps) =>
    world(async (w) => {
      const { turnId } = await PREPARE[name](w);
      // The first worker is slow, not dead: it waits for the provider while another takes the job.
      w.provider.inject(operation, { kind: 'hang', effect: true });
      await w.killDuring(JOB[name]);
      w.h.clock.advance(LEASE_SECONDS + 1);
      await Promise.all([w.h.drain(), w.h.drain()]);
      w.provider.releaseAll();
      await w.dead;
      await w.converge();
      expect(await w.keys()).toHaveLength(name === 'destroy' ? 0 : 1);
      expect(await turnOf(w, turnId)).toBe('completed');
    }, keeps),
  );
});
