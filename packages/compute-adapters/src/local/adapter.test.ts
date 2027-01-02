import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { FakeControlPlane } from '@yoke/testing/control-plane';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComputeAdapter, MachineObservation } from '../adapter.ts';
import {
  ComputeNotAllowedError,
  MachineNotFoundError,
  MachineNotRunningError,
  UnknownComputeAdapterError,
} from '../errors.ts';
import { getComputeAdapter } from '../registry.ts';

const KEY = '0193f3a0-0000-7000-8000-00000000aaaa:1';
const T1 = '0193f3a0-0000-7000-8000-000000000001';
const context = (id = 'local') => ({ profile: { id, kind: 'local', config: {} }, credentials: {} });
const ctx = context();
const request = {
  machineKey: KEY,
  lifetimeDeadlineAt: new Date(Date.now() + 60_000),
};

let baseDir: string;
let plane: FakeControlPlane;
let adapter: ComputeAdapter;
const open = () =>
  getComputeAdapter('local', { local: { baseDir, runtimeEnv: { YOKE_HEARTBEAT_INTERVAL_MS: '100' } } });
const boot = (token = 'synthetic-local-token-0001') => ({
  controlPlaneUrl: plane.url,
  token,
  runtimeVersion: 'test',
});

beforeEach(async () => {
  baseDir = await mkdtemp(join(tmpdir(), 'yoke-local-'));
  plane = await FakeControlPlane.start();
  adapter = open();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  const cleaner = open();
  for (const { ref } of await list(cleaner)) await cleaner.destroy(ctx, ref);
  expect(readdirSync(baseDir)).toEqual([]);
  await plane.close();
  await rm(baseDir, { recursive: true, force: true });
});

async function list(from: ComputeAdapter, scope = ctx): Promise<MachineObservation[]> {
  const machines: MachineObservation[] = [];
  for await (const machine of from.list(scope)) machines.push(machine);
  return machines;
}
const machineDir = () => join(baseDir, `machine-${encodeURIComponent(KEY)}`);
const pid = (): number => {
  const record = JSON.parse(readFileSync(join(machineDir(), 'machine.json'), 'utf8')) as {
    runtime: { pid: number };
  };
  return record.runtime.pid;
};
/** A process that ended stays in /proc until this one, its parent, has collected it. */
const isAlive = (id: number): boolean => {
  try {
    return !/^State:\s+[ZX]/m.test(readFileSync(`/proc/${String(id)}/status`, 'utf8'));
  } catch {
    return false;
  }
};

describe('local compute adapter', { timeout: 30_000 }, () => {
  it('creates one machine per key and starts one runtime per token', async () => {
    const [ref, again] = await Promise.all([adapter.create(ctx, request), open().create(ctx, request)]);
    expect(again).toEqual(ref);
    expect((await adapter.get(ctx, ref))?.state).toBe('created');
    await expect(adapter.pause(ctx, ref)).rejects.toThrow(MachineNotRunningError);

    vi.stubEnv('PLATFORM_SECRET', 'synthetic-platform-secret');
    await Promise.all([adapter.bootstrap(ctx, ref, boot()), adapter.bootstrap(ctx, ref, boot())]);
    await plane.waitForConnection();
    const first = pid();
    const environment = readFileSync(`/proc/${String(first)}/environ`, 'utf8');
    expect(environment).toContain('YOKE_WORKDIR=');
    expect(environment).not.toContain('synthetic-platform-secret');
    expect(await adapter.create(ctx, request)).toEqual(ref);
    expect(await list(adapter)).toEqual([expect.objectContaining({ ref, state: 'running' })]);
    expect(plane.connections).toBe(1);

    await adapter.bootstrap(ctx, ref, boot('synthetic-local-token-0002'));
    await plane.waitForConnection(2);
    expect(pid()).not.toBe(first);
    expect(isAlive(first)).toBe(false);
    for (const file of ['machine.json', 'runtime.log']) {
      expect(readFileSync(join(machineDir(), file), 'utf8')).not.toContain('synthetic-local-token');
    }
  });

  it('freezes and continues the same process, which keeps delivering', async () => {
    const ref = await adapter.create(ctx, request);
    await adapter.bootstrap(ctx, ref, boot());
    await plane.waitForConnection();
    const before = pid();
    plane.startTurn(T1, '/slow 2');
    await plane.waitFor(() => plane.events(T1).length > 3, 'the turn to run');

    await adapter.pause(ctx, ref);
    await adapter.pause(ctx, ref);
    expect((await adapter.get(ctx, ref))?.state).toBe('paused');
    // Frames that were on their way still come. After them nothing does, although the turn goes on for seconds.
    let [received, since] = [0, 0];
    const isStill = () => {
      if (plane.received.length !== received) [received, since] = [plane.received.length, performance.now()];
      return performance.now() - since > 500;
    };
    await plane.waitFor(isStill, 'the process to be still');
    expect(plane.events(T1).some(({ event }) => event.type === 'turn.completed')).toBe(false);
    // The control plane gives up on the silent connection while the machine is paused.
    plane.drop();

    await adapter.resume(ctx, ref, request.lifetimeDeadlineAt);
    await adapter.resume(ctx, ref, request.lifetimeDeadlineAt);
    const frames = await plane.turnEnd(T1);
    expect(frames.at(-1)?.event.type).toBe('turn.completed');
    const seqs = [...new Set(frames.map((f) => f.seq))].sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    expect(pid()).toBe(before);
    expect((await adapter.get(ctx, ref))?.state).toBe('running');
  });

  it('connects again at once after a pause that the connection did not survive', async () => {
    // With the heartbeat of a real machine, at which three missed pongs take 15 seconds.
    const usual = getComputeAdapter('local', { local: { baseDir } });
    const ref = await usual.create(ctx, request);
    await usual.bootstrap(ctx, ref, boot());
    await plane.waitForConnection();
    const before = pid();

    await usual.pause(ctx, ref);
    plane.strand();
    // No pause at a real provider was shorter than this from the inside.
    await sleep(3_000);
    await usual.resume(ctx, ref, request.lifetimeDeadlineAt);
    await plane.waitFor(() => plane.connections === 2, 'a new connection', 3_000);
    await plane.waitForConnection(2);
    plane.startTurn(T1, 'after the pause');
    expect((await plane.turnEnd(T1)).at(-1)?.event.type).toBe('turn.completed');
    expect(pid()).toBe(before);
  });

  it('ends the runtime at a pause that keeps only the disk, and needs a new one after it', async () => {
    const stopping = getComputeAdapter('local', {
      local: { baseDir, pauseKeeps: 'disk', runtimeEnv: { YOKE_HEARTBEAT_INTERVAL_MS: '100' } },
    });
    expect((await stopping.capabilities(ctx)).pause).toBe('disk');
    const ref = await stopping.create(ctx, request);
    await stopping.bootstrap(ctx, ref, boot());
    await plane.waitForConnection();
    const before = pid();

    await stopping.pause(ctx, ref);
    await stopping.pause(ctx, ref);
    expect(isAlive(before)).toBe(false);
    expect((await stopping.get(ctx, ref))?.state).toBe('paused');
    const next = boot('synthetic-local-token-0002');
    await expect(stopping.bootstrap(ctx, ref, next)).rejects.toThrow(MachineNotRunningError);

    await stopping.resume(ctx, ref, request.lifetimeDeadlineAt);
    await stopping.resume(ctx, ref, request.lifetimeDeadlineAt);
    expect((await stopping.get(ctx, ref))?.state).toBe('stopped');
    await stopping.bootstrap(ctx, ref, next);
    await plane.waitForConnection(2);
    expect(pid()).not.toBe(before);
    expect((await stopping.get(ctx, ref))?.state).toBe('running');
  });

  it.each([['running'], ['paused']])('destroys a %s machine completely, more than once', async (state) => {
    const ref = await adapter.create(ctx, request);
    await adapter.bootstrap(ctx, ref, boot());
    await plane.waitForConnection();
    const process = pid();
    if (state === 'paused') await adapter.pause(ctx, ref);
    await adapter.destroy(ctx, ref);
    expect(isAlive(process)).toBe(false);
    expect(existsSync(machineDir())).toBe(false);
    await adapter.destroy(ctx, ref);
    expect(await adapter.get(ctx, ref)).toBeNull();
    expect(await list(adapter)).toEqual([]);
    await expect(adapter.bootstrap(ctx, ref, boot())).rejects.toThrow(MachineNotFoundError);
  });

  it('finds machines again after a worker restart, including dead and half-made ones', async () => {
    const ref = await adapter.create(ctx, request);
    await adapter.bootstrap(ctx, ref, boot());
    await plane.waitForConnection();
    await mkdir(join(baseDir, 'machine-half%3A1'));

    const restarted = open();
    const found = await list(restarted);
    expect(found.map((m) => [m.ref.machineKey, m.state]).sort()).toEqual([
      [KEY, 'running'],
      ['half:1', 'created'],
    ]);
    expect((await list(restarted, context('other'))).map((m) => m.ref.machineKey)).toEqual(['half:1']);

    process.kill(pid(), 'SIGKILL');
    await expect.poll(async () => (await restarted.get(ctx, ref))?.state).toBe('stopped');
    await expect(restarted.resume(ctx, ref, request.lifetimeDeadlineAt)).rejects.toThrow(
      MachineNotRunningError,
    );
  });

  it('reports a runtime that cannot be started', async () => {
    const broken = getComputeAdapter('local', { local: { baseDir, runtimeCommand: ['/nonexistent'] } });
    const ref = await broken.create(ctx, request);
    await expect(broken.bootstrap(ctx, ref, boot())).rejects.toThrow(/ENOENT/);
    expect((await broken.get(ctx, ref))?.state).toBe('created');
  });

  it('refuses production and unknown kinds', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => getComputeAdapter('local')).toThrow(ComputeNotAllowedError);
    vi.unstubAllEnvs();
    expect(() => getComputeAdapter('mainframe')).toThrow(UnknownComputeAdapterError);
  });
});
