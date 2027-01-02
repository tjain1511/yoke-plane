import {
  type CreateMachine,
  getComputeAdapter,
  type MachineRef,
  type ProviderContext,
} from '@yoke/compute-adapters';
import { FakeComputeAdapter } from '@yoke/compute-adapters/testing';
import { RUNTIME_CONTROL_CHANNEL } from '@yoke/contracts';
import {
  beginProfileRemoval,
  consumeRuntimeToken,
  finishProfileRemoval,
  lockProviderProfileForRemoval,
  mintRuntimeToken,
  updateSession,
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
import { dispatchTurn } from './controller/dispatch.ts';
import { Reconciler } from './controller/reconciler.ts';
import type { JobRunner } from './jobs/runner.ts';
import { BOOT_SECONDS, GRACE_SECONDS, Harness, type HarnessOptions, IDLE_SECONDS } from './test-support.ts';

let db: MigratedDatabase;
let acme: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme } = await loadTenants(db.owner));
});
afterAll(() => db.drop());
beforeEach(() => resetSessions(db.owner));

const harness = (options?: HarnessOptions) => new Harness(db.app, acme, options);
const countMachines = () => db.owner.selectFrom('session_vms').select('id').execute();
const countTokens = () => db.owner.selectFrom('runtime_tokens').select('id').execute();

describe('turn.dispatch without a machine (M1-24)', () => {
  it('writes the row before it calls the provider, then starts the runtime once', async () => {
    const seen: unknown[] = [];
    class Watching extends FakeComputeAdapter {
      override async create(ctx: ProviderContext, request: CreateMachine): Promise<MachineRef> {
        const row = await db.owner
          .selectFrom('session_vms')
          .select(['status', 'lifetime_deadline_at'])
          .where('machine_key', '=', request.machineKey)
          .executeTakeFirst();
        seen.push(row);
        expect(request.lifetimeDeadlineAt).toEqual(row?.lifetime_deadline_at);
        return super.create(ctx, request);
      }
    }
    const boots: { controlPlaneUrl: string; token: string }[] = [];
    const h = harness({
      adapter: (clock) =>
        new Watching({
          now: () => clock.now(),
          onBootstrap: (_ref, boot) => {
            boots.push(boot);
          },
        }),
    });
    const { sessionId, turnId } = await h.session();
    await h.drain();

    expect(seen).toEqual([expect.objectContaining({ status: 'provisioning' })]);
    expect(await h.statuses(sessionId)).toEqual(['requested', 'provisioning', 'booting']);
    const machine = await h.machine(sessionId);
    expect(machine).toMatchObject({
      generation: 1,
      machineKey: `${sessionId}:1`,
      providerRef: { machineKey: `${sessionId}:1`, providerId: 'fake-1' },
    });
    expect(boots).toEqual([expect.objectContaining({ controlPlaneUrl: 'http://api.test:8080' })]);
    const binding = await consumeRuntimeToken(db.app, { token: boots[0]?.token ?? '', now: h.clock.now() });
    expect(binding).toMatchObject({ machineId: machine.id, sessionId, generation: 1 });
    // The api sends the turn when the runtime connects.
    expect((await h.turn(turnId)).status).toBe('queued');
  });

  it.each(['timeout-after-effect', 'timeout-before-effect'] as const)(
    'ends with one machine after a create %s',
    async (fault) => {
      const h = harness();
      h.adapter.failNext('create', fault);
      const { sessionId } = await h.session();
      await h.drain();
      expect((await h.machine(sessionId)).status).toBe('provisioning');
      h.clock.advance(5);
      await h.drain();
      expect((await h.machine(sessionId)).status).toBe('booting');
      expect(h.adapter.inventory()).toHaveLength(1);
      expect(await countMachines()).toHaveLength(1);
      expect(h.calls('bootstrap')).toBe(1);
    },
  );

  it('fails at once, with the reason, when cloud machines could not connect back', async () => {
    const h = harness();
    h.deps.adapterFor = () =>
      getComputeAdapter('daytona', {
        daytona: { platformId: 'test' },
        machineAddresses: { YOKE_CONTROL_PLANE_URL: 'http://api:8080' },
      });
    const { sessionId, turnId } = await h.session();
    await h.drain();
    const failure = expect.stringContaining('YOKE_CONTROL_PLANE_URL (api:8080)') as string;
    expect(await h.machine(sessionId)).toMatchObject({ status: 'failed', failure });
    expect(await h.turn(turnId)).toMatchObject({ status: 'failed', error: failure });
  });

  it('keeps how large the provider made the machine, and tells the page', async () => {
    const size = { vcpus: 4, memoryMib: 8192, diskMib: null, guaranteed: { vcpus: 2, memoryMib: 2048 } };
    const h = harness({ adapter: (clock) => new FakeComputeAdapter({ now: () => clock.now(), size }) });
    const { sessionId } = await h.session();
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', size });
    expect((await h.events(sessionId)).at(-1)).toMatchObject({ machine: { status: 'booting', size } });
  });

  it('makes a machine all the same when the provider does not say how large it is', async () => {
    const h = harness();
    h.adapter.size = () => Promise.reject(new Error('no answer'));
    const { sessionId } = await h.session();
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', size: null });
  });

  it('fails the machine and the turn when the provider refuses, and can try again later', async () => {
    const h = harness();
    h.adapter.failNext('create', 'reject');
    const { sessionId, turnId } = await h.session();
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'failed', failure: 'create was rejected' });
    const error = 'Could not start a machine: create was rejected';
    expect(await h.turn(turnId)).toMatchObject({ status: 'failed', error });
    expect((await h.events(sessionId)).slice(-2)).toMatchObject([
      { type: 'machine.status', machine: { status: 'failed' } },
      { type: 'turn.failed', turnId, error },
    ]);
    expect(h.adapter.inventory()).toEqual([]);

    await h.message(sessionId);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 2 });
  });

  it('refuses a provider without isolation outside development, before creating anything', async () => {
    const h = harness({ settings: { allowProcessIsolation: false } });
    const { sessionId, turnId } = await h.session();
    await h.drain();
    expect((await h.machine(sessionId)).failure).toContain('does not isolate machines');
    expect((await h.turn(turnId)).status).toBe('failed');
    expect(h.calls('create')).toBe(0);
  });

  it('gives up after repeated errors, tears down what may exist and fails the turn', async () => {
    const h = harness();
    for (let attempt = 0; attempt < 6; attempt++) h.adapter.failNext('create', 'timeout-after-effect');
    const { sessionId, turnId } = await h.session();
    for (let attempt = 0; attempt < 8; attempt++) {
      await h.drain();
      h.clock.advance(200);
    }
    expect(await h.machine(sessionId)).toMatchObject({ status: 'destroyed', failure: 'provision_failed' });
    expect(await h.turn(turnId)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('timed out') as unknown,
    });
    expect(h.adapter.inventory()).toEqual([]);
  });

  it('makes one machine when two workers handle the same turn at once', async () => {
    const h = harness();
    const payload = { ...(await h.session()), bootAttempt: 1 };
    await Promise.all([dispatchTurn(h.deps, acme, payload), dispatchTurn(h.deps, acme, payload)]);
    await h.drain();
    expect(await countMachines()).toHaveLength(1);
    expect(h.adapter.inventory()).toHaveLength(1);
    expect(h.calls('bootstrap')).toBe(1);
    expect(await countTokens()).toHaveLength(1);
    expect(await h.statuses(payload.sessionId)).toEqual(['requested', 'provisioning', 'booting']);
  });

  it('cancels the queued turn of a session that was ended', async () => {
    const h = harness();
    const { sessionId, turnId } = await h.session();
    await h.in((trx) => updateSession(trx, acme, sessionId, { status: 'archived' }));
    await h.drain();
    expect(await h.turn(turnId)).toMatchObject({ status: 'cancelled', error: 'user_ended' });
    expect(await countMachines()).toEqual([]);
  });
});

describe('turn.dispatch of a session whose provider profile was deleted', () => {
  const error =
    "Could not start a machine: the session's compute provider was removed. Move the session to another one";

  it.each<[string, (...args: Parameters<typeof beginProfileRemoval>) => Promise<unknown>]>([
    ['is being removed', beginProfileRemoval],
    ['was removed', finishProfileRemoval],
  ])('fails the turn when the profile %s', async (_state, remove) => {
    const tenant = await harness().profile();
    const h = new Harness(db.app, tenant);
    const { sessionId, turnId } = await h.session();
    await h.in((trx) => remove(trx, tenant, { profileId: tenant.profileId, now: h.clock.now() }));
    await h.drain();
    expect(await h.turn(turnId)).toMatchObject({ status: 'failed', error });
    expect(await h.events(sessionId)).toContainEqual({ v: 1, type: 'turn.failed', turnId, error });
    expect(await countMachines()).toEqual([]);
    expect(h.calls('create')).toBe(0);
  });

  it('waits for a delete that runs at the same time', async () => {
    const tenant = await harness().profile();
    const { profileId } = tenant;
    const h = new Harness(db.app, tenant);
    const payload = { ...(await h.session()), bootAttempt: 1 };
    const { dispatched } = await h.in(async (trx) => {
      await lockProviderProfileForRemoval(trx, tenant, profileId);
      const pending = dispatchTurn(h.deps, tenant, payload);
      await vi.waitFor(
        async () => {
          const waiting = await db.owner
            .$extendTables<{ pg_stat_activity: { pid: number; datname: string; wait_event_type: string } }>()
            .selectFrom('pg_stat_activity')
            .select('pid')
            .where((eb) => eb('datname', '=', eb.fn<string>('current_database')))
            .where('wait_event_type', '=', 'Lock')
            .execute();
          expect(waiting).toHaveLength(1);
        },
        { timeout: 10_000 },
      );
      await beginProfileRemoval(trx, tenant, { profileId, now: h.clock.now() });
      // In an object, so that the transaction does not wait for it.
      return { dispatched: pending };
    });
    await dispatched;
    expect(await h.turn(payload.turnId)).toMatchObject({ status: 'failed', error });
    expect(await countMachines()).toEqual([]);
  });
});

describe('a worker that dies between creating a machine and recording it', () => {
  /** The first `create` works at the provider, and then the worker is gone. */
  class Crashing extends FakeComputeAdapter {
    #crashed = false;
    override async create(ctx: ProviderContext, request: CreateMachine): Promise<MachineRef> {
      const ref = await super.create(ctx, request);
      if (this.#crashed) return ref;
      this.#crashed = true;
      throw new Error('the worker died');
    }
  }
  const crash = async () => {
    const h = harness({ adapter: (clock) => new Crashing({ now: () => clock.now() }) });
    const session = await h.session();
    // Called directly, so nothing records the failure, as after a real crash.
    await expect(dispatchTurn(h.deps, acme, { ...session, bootAttempt: 1 })).rejects.toThrow('died');
    expect(await h.machine(session.sessionId)).toMatchObject({ status: 'provisioning', providerRef: null });
    expect(h.adapter.inventory()).toHaveLength(1);
    return { h, ...session };
  };

  it('is continued by the next run of the job', async () => {
    const { h, sessionId } = await crash();
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 1 });
    expect(h.adapter.inventory()).toHaveLength(1);
  });

  it('is continued by the reconciler when the job is gone', async () => {
    const { h, sessionId } = await crash();
    await db.owner.deleteFrom('jobs').execute();
    const reconciler = new Reconciler(h.deps);
    // In flight for all the reconciler knows: neither continued nor taken for an orphan.
    await reconciler.tick();
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('provisioning');
    expect(h.adapter.inventory()).toHaveLength(1);

    h.clock.advance(GRACE_SECONDS);
    await reconciler.tick();
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 1 });
    expect(h.adapter.inventory()).toHaveLength(1);
    expect(h.calls('bootstrap')).toBe(1);
  });
});

describe('a worker that dies while it starts the runtime', () => {
  /** The first bootstrap never comes back, either before or after it had its effect in the machine. */
  const interrupted = (at: 'before the runtime' | 'after the runtime', capabilities = {}) => {
    const started = new Set<string>();
    const tokens: string[] = [];
    let hang = false;
    class Interrupted extends FakeComputeAdapter {
      override async bootstrap(...args: Parameters<FakeComputeAdapter['bootstrap']>) {
        const { token } = args[2];
        tokens.push(token);
        if (!hang) return super.bootstrap(...args);
        hang = false;
        if (at === 'after the runtime') await super.bootstrap(...args);
        return new Promise<never>(() => undefined);
      }
    }
    const h = harness({
      // Longer than a lease, so that the timeout does not hide what another worker does.
      settings: { bootTimeoutSeconds: 300 },
      adapter: (clock) =>
        new Interrupted({
          now: () => clock.now(),
          capabilities,
          // Like the real ones: a token whose runtime is there already starts no other.
          onBootstrap: (_ref, boot) => void started.add(boot.token),
        }),
    });
    /** Runs what is due on a worker that gets stuck in the bootstrap. */
    const stuck = async (): Promise<JobRunner> => {
      hang = true;
      const before = tokens.length;
      const runner = h.runner('old');
      await expect
        .poll(async () => {
          await runner.tick();
          return tokens.length;
        })
        .toBe(before + 1);
      return runner;
    };
    return { h, started, tokens, stuck };
  };
  const handBack = (_h: Harness, old: JobRunner) => old.stop(0);
  // Nothing is handed back, so its lease has to run out.
  const crash = (h: Harness) => {
    h.clock.advance(61);
    return Promise.resolve();
  };

  it.each([
    { at: 'before the runtime', how: 'is stopped', end: handBack },
    { at: 'after the runtime', how: 'is stopped', end: handBack },
    { at: 'before the runtime', how: 'is killed', end: crash },
    { at: 'after the runtime', how: 'is killed', end: crash },
  ] as const)('is followed by one that finishes the same boot: $how $at', async ({ at, end }) => {
    const { h, started, tokens, stuck } = interrupted(at);
    const { sessionId, turnId } = await h.session();
    const old = await stuck();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 1 });

    await end(h, old);
    await h.drain();
    expect(tokens).toHaveLength(2);
    // The same token, so a runtime that is there already stays, and nothing starts a second one.
    expect(started.size).toBe(1);
    expect(await consumeRuntimeToken(db.app, { token: tokens[1] ?? '', now: h.clock.now() })).toBeDefined();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 1 });
    expect((await h.turn(turnId)).status).toBe('queued');
    expect(h.adapter.inventory()).toHaveLength(1);
  });

  it('is followed by one that finishes the start after a pause that kept only the disk', async () => {
    const { h, started, tokens, stuck } = interrupted('before the runtime', { pause: 'disk' });
    const { sessionId, machine } = await h.runningSession();
    await consumeRuntimeToken(db.app, { token: tokens[0] ?? '', now: h.clock.now() });
    h.clock.advance(IDLE_SECONDS);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('paused');

    await h.message(sessionId);
    const old = await stuck();
    await old.stop(0);
    await h.drain();
    expect(tokens).toHaveLength(3);
    expect(tokens[2]).toBe(tokens[1]);
    expect(started.size).toBe(2);
    expect(await h.machine(sessionId)).toMatchObject({ id: machine.id, status: 'resuming' });
  });

  it('is not needed any more when the runtime has connected meanwhile', async () => {
    const { h, tokens, stuck } = interrupted('after the runtime');
    const { sessionId } = await h.session();
    const old = await stuck();
    await h.connect(sessionId);
    await old.stop(0);
    await h.drain();
    expect(tokens).toHaveLength(1);
    expect((await h.machine(sessionId)).status).toBe('running');
  });
});

describe('turn.dispatch with a machine', () => {
  it('notifies the api when it runs', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    const heard = await listenForTest(db.appUrl, RUNTIME_CONTROL_CHANNEL);
    try {
      await h.message(sessionId);
      await h.drain();
      await vi.waitFor(() => {
        expect(heard.payloads).toContain(`${acme.organizationId}:${machine.id}`);
      });
    } finally {
      await heard.stop();
    }
    expect(h.calls('create')).toBe(1);
  });

  it('resumes a paused one without a new token', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    h.clock.advance(120);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('paused');

    h.adapter.failNext('resume', 'timeout-before-effect');
    await h.message(sessionId);
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('resuming');
    h.clock.advance(5);
    await h.drain();
    expect(h.calls('resume')).toBe(2);
    expect(h.adapter.inventory()[0]?.state).toBe('running');
    expect(h.calls('bootstrap')).toBe(1);
    expect(await countTokens()).toHaveLength(1);

    // The boot timeout job of the first boot is still there and must not hit the resumed machine.
    h.clock.advance(BOOT_SECONDS - 10);
    await h.drain();
    const resumed = await h.connect(sessionId);
    expect(resumed).toMatchObject({ id: machine.id, status: 'running' });
    expect(resumed.lifetimeDeadlineAt).toEqual(machine.lifetimeDeadlineAt);
  });

  it('replaces a paused one that the provider lost', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    h.clock.advance(120);
    await h.tick();
    await h.adapter.destroy(h.ctx, { machineKey: machine.machineKey, providerId: '' });
    const turnId = await h.message(sessionId);
    await h.drain();
    h.clock.advance(5);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 2 });
    expect((await h.turn(turnId)).status).toBe('queued');
  });

  it('waits for one that is being destroyed, then starts the next generation', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    h.clock.advance(600);
    // The message arrives after the deadline, before the clock loop came round.
    const turnId = await h.message(sessionId);
    h.adapter.failNext('destroy', 'timeout-before-effect');
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ id: machine.id, status: 'destroying' });
    h.clock.advance(5);
    await h.drain();
    h.clock.advance(5);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 2 });
    expect((await h.turn(turnId)).status).toBe('queued');
    expect(h.adapter.inventory()).toHaveLength(1);
  });
});

describe('resuming a machine whose pause keeps only the disk', () => {
  const pausing = (options: { resumeSeconds?: number } = {}) => {
    const boots: string[] = [];
    class DiskOnly extends FakeComputeAdapter {
      override resume(...args: Parameters<FakeComputeAdapter['resume']>) {
        h.clock.advance(options.resumeSeconds ?? 0);
        return super.resume(...args);
      }
    }
    const h: Harness = harness({
      adapter: (clock) =>
        new DiskOnly({
          now: () => clock.now(),
          capabilities: { pause: 'disk' },
          onBootstrap: (_ref, boot) => {
            boots.push(boot.token);
          },
        }),
    });
    /** The handshake as the api does it. Returns the token for the next one. */
    const present = async (token = '') => {
      const now = h.clock.now();
      const consumed = await consumeRuntimeToken(db.app, { token, now });
      if (!consumed) return undefined;
      const { machineId, tokenId: replaces } = consumed;
      const expiresAt = new Date(now.getTime() + 3_600_000);
      return h.in((trx) => mintRuntimeToken(trx, acme, { machineId, expiresAt, replaces }));
    };
    const pause = async (sessionId: string) => {
      h.clock.advance(IDLE_SECONDS);
      await h.tick();
      expect((await h.machine(sessionId)).status).toBe('paused');
    };
    return { h, boots, present, pause };
  };

  it('starts a new runtime each time, and the old token works until the new one is used', async () => {
    const { h, boots, present, pause } = pausing();
    const { sessionId, machine } = await h.runningSession();
    const old = await present(boots[0]);
    await pause(sessionId);

    const turnId = await h.message(sessionId);
    await h.drain();
    expect(boots).toHaveLength(2);
    expect(h.adapter.inventory()[0]?.state).toBe('running');
    // Only the runtime itself can say that it is ready.
    expect((await h.machine(sessionId)).status).toBe('resuming');
    expect(await present(old)).toBeDefined();
    expect(await present(boots[1])).toBeDefined();
    expect(await present(old)).toBeUndefined();
    const resumed = await h.connect(sessionId);
    expect(resumed).toMatchObject({
      id: machine.id,
      status: 'running',
      lifetimeDeadlineAt: machine.lifetimeDeadlineAt,
    });

    await h.setTurn(turnId, 'dispatched', 'running', 'completed');
    await pause(sessionId);
    await h.message(sessionId);
    await h.drain();
    expect(boots).toHaveLength(3);
    expect(new Set(boots).size).toBe(3);
    expect(await countMachines()).toHaveLength(1);
  });

  it('starts one runtime when the job is repeated or runs twice at once', async () => {
    const { h, boots, present, pause } = pausing();
    const { sessionId } = await h.runningSession();
    await present(boots[0]);
    await pause(sessionId);

    const [one, two] = [await h.message(sessionId), await h.message(sessionId)];
    const run = (turnId: string) => dispatchTurn(h.deps, acme, { sessionId, turnId, bootAttempt: 1 });
    await Promise.all([run(one), run(two)]);
    await run(one);
    await h.drain();
    expect(boots).toHaveLength(2);

    expect(await present(boots[1])).toBeDefined();
    await h.connect(sessionId);
    await run(one);
    expect(boots).toHaveLength(2);
    expect((await h.machine(sessionId)).status).toBe('running');
  });

  it('repeats a bootstrap that timed out with the same token', async () => {
    const { h, boots, present, pause } = pausing();
    const { sessionId } = await h.runningSession();
    await present(boots[0]);
    await pause(sessionId);
    h.adapter.failNext('bootstrap', 'timeout-after-effect');
    await h.message(sessionId);
    await h.drain();
    expect(boots).toHaveLength(3);
    expect(boots[2]).toBe(boots[1]);
    expect((await h.machine(sessionId)).status).toBe('resuming');
  });

  it('gives up the machine when no runtime can be started, and keeps the turn for the next one', async () => {
    const { h, boots, present, pause } = pausing();
    const { sessionId, machine } = await h.runningSession();
    await present(boots[0]);
    await pause(sessionId);
    h.adapter.failNext('bootstrap', 'reject');
    const turnId = await h.message(sessionId);
    await h.drain();
    h.clock.advance(2);
    await h.drain();
    const old = await db.owner
      .selectFrom('session_vms')
      .select(['status', 'failure'])
      .where('id', '=', machine.id)
      .executeTakeFirst();
    expect(old).toEqual({ status: 'destroyed', failure: 'boot_timeout' });
    expect(await h.audit('machine.destroy')).toEqual([expect.objectContaining({ reason: 'boot_timeout' })]);
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 2 });
    expect((await h.turn(turnId)).status).toBe('queued');
    expect(h.adapter.inventory()).toHaveLength(1);
  });

  it('gives the new runtime the whole boot timeout, however long the provider took', async () => {
    const { h, boots, present, pause } = pausing({ resumeSeconds: BOOT_SECONDS - 10 });
    const { sessionId, machine } = await h.runningSession();
    await present(boots[0]);
    await pause(sessionId);
    const turnId = await h.message(sessionId);
    await h.drain();
    h.clock.advance(BOOT_SECONDS - 1);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ id: machine.id, status: 'resuming' });
    h.clock.advance(1);
    await h.drain();
    h.clock.advance(2);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 2 });
    expect((await h.turn(turnId)).status).toBe('queued');
  });
});

describe('boot timeout', () => {
  it('tries one more machine, then fails the turn', async () => {
    const h = harness();
    const { sessionId, turnId } = await h.session();
    await h.drain();
    h.clock.advance(BOOT_SECONDS - 1);
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('booting');

    h.clock.advance(1);
    await h.drain();
    h.clock.advance(2);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 2 });
    expect((await h.turn(turnId)).status).toBe('queued');
    expect(h.adapter.inventory()).toHaveLength(1);

    h.clock.advance(BOOT_SECONDS);
    await h.drain();
    h.clock.advance(60);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({
      status: 'destroyed',
      generation: 2,
      failure: 'boot_timeout',
    });
    expect(await h.turn(turnId)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('did not start in time') as unknown,
    });
    expect(h.adapter.inventory()).toEqual([]);
  });

  it('does not wait when the runtime cannot be started', async () => {
    const h = harness();
    h.adapter.failNext('bootstrap', 'timeout-after-effect');
    const first = await h.session();
    await h.drain();
    expect(await h.machine(first.sessionId)).toMatchObject({ status: 'booting', generation: 1 });
    expect(await countTokens()).toHaveLength(1);

    h.adapter.failNext('bootstrap', 'reject');
    const second = await h.session();
    await h.drain();
    h.clock.advance(2);
    await h.drain();
    expect(await h.machine(second.sessionId)).toMatchObject({ status: 'booting', generation: 2 });
  });
});
