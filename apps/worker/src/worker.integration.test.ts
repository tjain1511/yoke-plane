import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ComputeAdapter, getComputeAdapter } from '@yoke/compute-adapters';
import { consumeRuntimeToken, withAdvisoryLock } from '@yoke/db';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  type TestTenant,
} from '@yoke/db/testing';
import { systemClock } from '@yoke/domain';
import { FakeControlPlane } from '@yoke/testing/control-plane';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { clockTick } from './controller/clock.ts';
import { createHealthServer } from './health-server.ts';
import { enqueue } from './jobs/kinds.ts';
import { Harness, IDLE_SECONDS } from './test-support.ts';
import { startWorker } from './worker.ts';

let db: MigratedDatabase;
let acme: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme } = await loadTenants(db.owner));
});
afterAll(() => db.drop());
beforeEach(() => resetSessions(db.owner));

describe('singleton loops', () => {
  it('do not run in two workers at the same time', async () => {
    const h = new Harness(db.app, acme);
    await h.runningSession();
    h.clock.advance(IDLE_SECONDS);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acted = 0;
    const loop = (wait: Promise<void>) => () =>
      withAdvisoryLock(db.app, 'test.clock', async () => {
        acted++;
        await clockTick(h.deps);
        await wait;
      });
    const first = loop(held)();
    await expect.poll(() => acted).toBe(1);
    expect(await loop(Promise.resolve())()).toBe(false);
    expect(acted).toBe(1);
    release();
    expect(await first).toBe(true);
    // Free again, also after an error.
    const failing = withAdvisoryLock(db.app, 'test.clock', () => Promise.reject(new Error('boom')));
    await expect(failing).rejects.toThrow('boom');
    expect(await loop(Promise.resolve())()).toBe(true);
  });
});

describe('a whole worker with the local adapter', () => {
  let baseDir: string;
  let plane: FakeControlPlane;
  let adapter: ComputeAdapter;
  beforeEach(async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'yoke-worker-'));
    plane = await FakeControlPlane.start();
    adapter = getComputeAdapter('local', {
      local: { baseDir, runtimeEnv: { YOKE_HEARTBEAT_INTERVAL_MS: '100' } },
    });
  });

  it('continues a machine that lost its processes in the pause with a new runtime', async () => {
    const h = new Harness(db.app, acme);
    const stopping = getComputeAdapter('local', {
      local: { baseDir, pauseKeeps: 'disk', runtimeEnv: { YOKE_HEARTBEAT_INTERVAL_MS: '100' } },
    });
    h.deps.adapterFor = () => stopping;
    h.deps.settings = { ...h.deps.settings, controlPlaneUrl: plane.url };
    try {
      const { sessionId, machine } = await h.runningSession();
      await plane.waitForConnection();
      h.clock.advance(IDLE_SECONDS);
      await h.tick();
      expect((await h.machine(sessionId)).status).toBe('paused');

      await h.message(sessionId);
      await h.drain();
      await plane.waitForConnection(2);
      const tokens = plane.received.flatMap(({ frame }) => (frame.type === 'hello' ? [frame.token] : []));
      expect(tokens).toHaveLength(2);
      const present = (token = '') => consumeRuntimeToken(db.app, { token, now: h.clock.now() });
      expect(await present(tokens[1])).toMatchObject({ machineId: machine.id, generation: 1 });
      expect(await present(tokens[0])).toBeUndefined();
    } finally {
      for await (const { ref } of stopping.list(h.ctx)) await stopping.destroy(h.ctx, ref);
      await plane.close();
      expect(readdirSync(baseDir)).toEqual([]);
      await rm(baseDir, { recursive: true, force: true });
    }
  });

  it('finishes a boot that the worker before it was stopped in, with the same runtime', async () => {
    const h = new Harness(db.app, acme);
    /** The runtime starts, and the first worker never hears of it. */
    let begun = 0;
    const deaf: ComputeAdapter = {
      ...adapter,
      bootstrap: async (...args) => {
        await adapter.bootstrap(...args);
        begun++;
        return new Promise<never>(() => undefined);
      },
    };
    const start = (used: ComputeAdapter) =>
      startWorker({
        deps: {
          ...h.deps,
          clock: systemClock,
          adapterFor: () => used,
          settings: { ...h.deps.settings, controlPlaneUrl: plane.url },
        },
        databaseUrl: db.appUrl,
        jobs: { concurrency: 5, deliveryConcurrency: 5, leaseSeconds: 60, pollSeconds: 600 },
        clockIntervalSeconds: 1,
        reconcileIntervalSeconds: 600,
      });
    const startJob = () =>
      db.owner
        .selectFrom('jobs')
        .select(['leased_by', 'finished_at'])
        .where('kind', '=', 'vm.start_runtime')
        .executeTakeFirst();
    let worker = start(deaf);
    try {
      const { sessionId } = await h.session();
      await expect.poll(() => begun, { timeout: 10_000 }).toBe(1);
      await plane.waitForConnection();
      await worker.stop();
      // Not after the end of the lease, but now.
      expect(await startJob()).toEqual({ leased_by: null, finished_at: null });

      worker = start(adapter);
      await expect
        .poll(async () => (await startJob())?.finished_at, { timeout: 10_000 })
        .toBeInstanceOf(Date);
      expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 1 });
      expect(plane.received.filter(({ frame }) => frame.type === 'hello')).toHaveLength(1);
    } finally {
      await worker.stop();
      for await (const { ref } of adapter.list(h.ctx)) await adapter.destroy(h.ctx, ref);
      await plane.close();
      await rm(baseDir, { recursive: true, force: true });
    }
  }, 40_000);

  it('turns a queued turn into a connected runtime, and destroys it completely', async () => {
    const h = new Harness(db.app, acme);
    const worker = startWorker({
      deps: {
        ...h.deps,
        clock: systemClock,
        adapterFor: () => adapter,
        settings: { ...h.deps.settings, controlPlaneUrl: plane.url },
      },
      databaseUrl: db.appUrl,
      // Polling is too slow for this test, so it also shows that notifications arrive.
      jobs: { concurrency: 5, deliveryConcurrency: 5, leaseSeconds: 60, pollSeconds: 600 },
      clockIntervalSeconds: 1,
      reconcileIntervalSeconds: 1,
    });
    const server = createHealthServer(worker.health);
    try {
      server.listen(0, '127.0.0.1');
      const health = async () => {
        const { port } = server.address() as AddressInfo;
        const response = await fetch(`http://127.0.0.1:${String(port)}/healthz`);
        return { code: response.status, body: await response.json() };
      };
      const ok = {
        jobs: 'ok',
        deliveries: 'ok',
        purge: 'ok',
        uploads: 'ok',
        clock: 'ok',
        approvals: 'ok',
        reconciler: 'ok',
        partitions: 'ok',
        secrets: 'ok',
      };
      await expect.poll(health).toMatchObject({ code: 200, body: { status: 'ok', checks: ok } });

      const { sessionId } = await h.session();
      await plane.waitForConnection();
      const hello = plane.received[0]?.frame;
      if (hello?.type !== 'hello') throw new Error('no hello');
      const machine = await h.connect(sessionId);
      const binding = await consumeRuntimeToken(db.app, { token: hello.token, now: new Date() });
      expect(binding).toMatchObject({ machineId: machine.id, sessionId, generation: 1 });

      const directory = join(baseDir, `machine-${encodeURIComponent(machine.machineKey)}`);
      const { runtime } = JSON.parse(readFileSync(join(directory, 'machine.json'), 'utf8')) as {
        runtime: { pid: number };
      };
      expect(existsSync(`/proc/${String(runtime.pid)}`)).toBe(true);

      await h.in((trx) =>
        enqueue(trx, acme, {
          kind: 'vm.destroy',
          key: machine.id,
          payload: { machineId: machine.id, reason: 'user_ended' },
          runAt: new Date(),
        }),
      );
      await expect
        .poll(async () => (await h.machine(sessionId)).status, { timeout: 15_000 })
        .toBe('destroyed');
      expect(existsSync(`/proc/${String(runtime.pid)}`)).toBe(false);
      expect(existsSync(directory)).toBe(false);
    } finally {
      await worker.stop();
      server.close();
      server.closeAllConnections();
      const left: string[] = [];
      for await (const { ref } of adapter.list(h.ctx)) {
        left.push(ref.machineKey);
        await adapter.destroy(h.ctx, ref);
      }
      await plane.close();
      expect(left).toEqual([]);
      expect(readdirSync(baseDir)).toEqual([]);
      await rm(baseDir, { recursive: true, force: true });
    }
  });
});
