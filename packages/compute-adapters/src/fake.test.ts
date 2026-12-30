import { describe, expect, it } from 'vitest';
import type { MachineObservation } from './adapter.ts';
import { ComputeRejectedError, ComputeTimeoutError, MachineNotFoundError } from './errors.ts';
import { FakeComputeAdapter } from './fake.ts';

const context = (id = 'p1') => ({ profile: { id, kind: 'fake', config: {} }, credentials: {} });
const ctx = context();
const request = (machineKey = 's:1') => ({ machineKey, lifetimeDeadlineAt: new Date(0) });
const boot = { controlPlaneUrl: 'http://api', token: 'x'.repeat(32), runtimeVersion: '1' };

describe('FakeComputeAdapter', () => {
  it('follows the lifecycle and is idempotent where the interface says so', async () => {
    const booted: string[] = [];
    const fake = new FakeComputeAdapter({
      now: () => new Date(5),
      onBootstrap: (ref) => void booted.push(ref.machineKey),
    });
    const [ref, again] = await Promise.all([fake.create(ctx, request()), fake.create(ctx, request())]);
    expect(again).toEqual(ref);
    expect(await fake.get(ctx, ref)).toEqual({ ref, state: 'created', createdAt: new Date(5) });
    await fake.bootstrap(ctx, ref, boot);
    expect(booted).toEqual(['s:1']);
    await fake.pause(ctx, ref);
    expect((await fake.get(ctx, ref))?.state).toBe('paused');
    expect(await fake.resume(ctx, ref, new Date(0))).toEqual({ firesAt: null });
    expect((await fake.get(ctx, ref))?.state).toBe('running');
    await fake.create(context('p2'), request('s:2'));
    const listed: MachineObservation[] = [];
    for await (const machine of fake.list(context('p2'))) listed.push(machine);
    expect(listed.map((m) => m.ref.machineKey)).toEqual(['s:2']);
    await fake.destroy(ctx, ref);
    await fake.destroy(ctx, ref);
    await expect(fake.pause(ctx, ref)).rejects.toThrow(MachineNotFoundError);
    expect(fake.inventory()).toHaveLength(1);
  });

  it('has no runtime after a resume when a pause keeps only the disk', async () => {
    const fake = new FakeComputeAdapter({ capabilities: { pause: 'disk' } });
    const ref = await fake.create(ctx, request());
    await fake.bootstrap(ctx, ref, boot);
    await fake.pause(ctx, ref);
    await fake.resume(ctx, ref, new Date(0));
    expect((await fake.get(ctx, ref))?.state).toBe('stopped');
    await fake.bootstrap(ctx, ref, boot);
    await fake.resume(ctx, ref, new Date(0));
    expect((await fake.get(ctx, ref))?.state).toBe('running');
  });

  it('removes a machine when its own timer runs out, unless the timer is set again', async () => {
    let now = 0;
    const fake = new FakeComputeAdapter({
      now: () => new Date(now * 1000),
      capabilities: { maxLifetimeSeconds: 100 },
    });
    const lifetimeDeadlineAt = new Date(1_000_000);
    const ref = await fake.create(ctx, { machineKey: 's:1', lifetimeDeadlineAt });
    now = 90;
    expect(await fake.rearmBackstop(ctx, ref, lifetimeDeadlineAt)).toEqual({ firesAt: new Date(190_000) });
    now = 189;
    expect(fake.inventory()).toHaveLength(1);
    now = 190;
    expect(await fake.get(ctx, ref)).toBeNull();
  });

  it('injects each fault once, with or without the effect', async () => {
    const fake = new FakeComputeAdapter();
    fake.failNext('create', 'timeout-before-effect');
    fake.failNext('create', 'reject');
    fake.failNext('create', 'timeout-after-effect');
    await expect(fake.create(ctx, request())).rejects.toThrow(ComputeTimeoutError);
    expect(fake.inventory()).toEqual([]);
    await expect(fake.create(ctx, request())).rejects.toThrow(ComputeRejectedError);
    expect(fake.inventory()).toEqual([]);
    await expect(fake.create(ctx, request())).rejects.toThrow(ComputeTimeoutError);
    expect(fake.inventory()).toHaveLength(1);
    const ref = await fake.create(ctx, request());
    expect(fake.inventory()).toEqual([expect.objectContaining({ ref })]);

    fake.failNext('destroy', 'timeout-after-effect');
    await expect(fake.destroy(ctx, ref)).rejects.toThrow(ComputeTimeoutError);
    expect(fake.inventory()).toEqual([]);
    expect(fake.calls.map((c) => c.operation)).toEqual(['create', 'create', 'create', 'create', 'destroy']);
  });
});
