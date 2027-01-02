// Billable. Run it as described in docs/development/testing.md.
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { MachineObservation, MachineRef, ProviderContext } from '../adapter.ts';
import type { MachineShell } from '../bootstrap.ts';
import { ComputeRejectedError, ComputeUnsupportedError } from '../errors.ts';
import { HARNESSES, HIDDEN, insideMachine, log, timed, TURNS, until } from '../live/in-machine.ts';
import { createRailwayAdapter } from './adapter.ts';
import { RailwayClient } from './client.ts';

const MAX_USD = 0.25;
/** List price of 2 vCPU and 2 GB, read on 2026-12-28. */
const USD_PER_SECOND = (2 * 0.000926 + 2 * 0.000463) / 60;
const LIFETIME_MS = 30 * 60_000;

const env = (name: string) => process.env[name] ?? '';
const budget = Number(process.env['YOKE_LIVE_BUDGET_USD']);
const token = env('RAILWAY_TOKEN');
const projectId = env('RAILWAY_PROJECT_ID');
const environment = env('RAILWAY_ENVIRONMENT') || 'production';
const runId = `live-${Date.now().toString(36)}`;
const open = () =>
  createRailwayAdapter({
    platformId: runId,
    runtimeBundle: env('YOKE_RUNTIME_BUNDLE') || '/opt/yoke/runtime/main.mjs',
  });
const adapter = open();
const byName = /^[0-9a-f-]{36}$/i.test(environment) ? { environmentId: environment } : { environment };
const context = (config: Record<string, unknown> = {}, other = token): ProviderContext => ({
  profile: { id: 'live', kind: 'railway', config: { projectId, ...byName, ...config } },
  credentials: { token: other },
});
const ctx = context();
const ready = budget >= MAX_USD && token !== '' && projectId !== '';
const client = new RailwayClient({
  baseUrl: 'https://backboard.railway.com',
  token,
  timeoutMs: 60_000,
  retryDelayMs: 500,
});

let environmentId = '';
const Listed = z.object({
  sandboxes: z.object({
    edges: z.array(z.object({ node: z.object({ id: z.string(), name: z.string().nullable() }) })),
  }),
});
/** Every live sandbox of the environment, whoever made it. */
const everything = async (): Promise<string[]> => {
  const { sandboxes } = await client.graphql(
    Listed,
    'query($id: String!) { sandboxes(environmentId: $id, active: true, first: 100) { edges { node { id name } } } }',
    { id: environmentId },
  );
  return sandboxes.edges.map(({ node }) => node.id).sort();
};
async function list(): Promise<MachineObservation[]> {
  const machines: MachineObservation[] = [];
  for await (const machine of adapter.list(ctx)) machines.push(machine);
  return machines;
}

let billedMs = 0;
const born = new Map<string, number>();
async function create(machineKey: string, lifetimeDeadlineAt = new Date(Date.now() + LIFETIME_MS)) {
  const ref = await timed('create', () => adapter.create(ctx, { machineKey, lifetimeDeadlineAt }));
  if (!born.has(ref.providerId)) born.set(ref.providerId, Date.now());
  return ref;
}
async function destroy(ref: MachineRef): Promise<void> {
  await timed('destroy', () => adapter.destroy(ctx, ref));
  billedMs += Date.now() - (born.get(ref.providerId) ?? Date.now());
}

let before: string[] | undefined;
beforeAll(async () => {
  if (!(budget >= MAX_USD)) throw new Error(`needs YOKE_LIVE_BUDGET_USD of at least ${String(MAX_USD)}`);
  if (!ready) throw new Error('needs RAILWAY_TOKEN and RAILWAY_PROJECT_ID');
  const { project } = await client.graphql(
    z.object({
      project: z.object({
        environments: z.object({
          edges: z.array(z.object({ node: z.object({ id: z.string(), name: z.string() }) })),
        }),
      }),
    }),
    'query($id: String!) { project(id: $id) { environments { edges { node { id name } } } } }',
    { id: projectId },
  );
  const found = project.environments.edges.find(({ node }) => [node.id, node.name].includes(environment));
  if (!found) throw new Error('the project does not have RAILWAY_ENVIRONMENT');
  environmentId = found.node.id;
  before = await everything();
  log('others-before', { count: before.length });
});
// Also after a failed test. What this misses, Railway destroys when it has been idle for long enough.
afterAll(async () => {
  if (!before) return;
  for (const { ref } of await list()) await adapter.destroy(ctx, ref);
  const left = await list();
  const after = await everything();
  log('sweep', {
    platform: runId,
    left: left.length,
    inEnvironment: after.length,
    estimatedUsd: Number(((billedMs / 1000) * USD_PER_SECOND).toFixed(4)),
  });
  expect(left).toEqual([]);
  expect(after.filter((id) => !before?.includes(id))).toEqual([]);
});

describe('the adapter on Railway', () => {
  it('validates a profile without provisioning', async () => {
    expect(await timed('validateProfile', () => adapter.validateProfile(ctx))).toEqual({ ok: true });
    const attempts: [ProviderContext, RegExp][] = [
      [context({}, 'not-a-real-token'), /not authorized/i],
      [context({ environmentId: undefined, environment: 'mars' }), /environment/],
      [context({ memoryMib: 4096, cpu: 1 }), /memoryMib: at most/],
    ];
    for (const [wrong, reason] of attempts) {
      const answer = await adapter.validateProfile(wrong);
      expect(answer).toMatchObject({ ok: false, problems: [expect.stringMatching(reason)] });
      log('invalid', { reason: String(reason) });
    }
    log('capabilities', { ...(await adapter.capabilities(ctx)) });
    expect(await list()).toEqual([]);
  });

  it('gives a machine the most that the plan allows, and the machine has it', async () => {
    const { maxCpu: cpu, maxMemoryMib: memoryMib } = await adapter.capabilities(ctx);
    const most = context({ cpu, memoryMib });
    expect(await adapter.validateProfile(most)).toEqual({ ok: true });
    const request = { machineKey: `${runId}-most:1`, lifetimeDeadlineAt: new Date(Date.now() + LIFETIME_MS) };
    const ref = await timed('create-most', () => adapter.create(most, request));
    born.set(ref.providerId, Date.now());
    expect(await adapter.size(most, ref)).toEqual({ vcpus: cpu, memoryMib, diskMib: null });
    const command = 'nproc; cat /sys/fs/cgroup/memory.max; grep MemTotal /proc/meminfo';
    const { stdout } = await client.shell(environmentId, ref.providerId).run({ command, env: {} }, 30_000);
    log('machine-most', { stdout });
    const [vcpus, memory] = stdout.split(/\s+/).map(Number);
    expect(vcpus).toBe(cpu);
    // The machine starts with less and gets more as it uses it. This is how much it may have.
    expect(memory).toBeGreaterThan(memoryMib * 1024 ** 2 * 0.99);
    await destroy(ref);
    expect(await adapter.get(ctx, ref)).toBeNull();
  });

  it('refuses memory above the plan, and leaves nothing', async () => {
    const request = { machineKey: `${runId}-big:1`, lifetimeDeadlineAt: new Date(Date.now() + LIFETIME_MS) };
    const error: unknown = await adapter
      .create(context({ memoryMib: 4096 }), request)
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ComputeRejectedError);
    expect((error as Error).message).toContain('The account at Railway does not allow this machine: ');
    log('refused', { message: (error as Error).message.slice(0, 200) });
    expect(await list()).toEqual([]);
  });

  it('creates once per key, cannot pause, and destroys', async () => {
    const machineKey = `${runId}-a:1`;
    const lifetimeDeadlineAt = new Date(Date.now() + LIFETIME_MS);
    const [ref, atOnce] = await Promise.all([
      create(machineKey, lifetimeDeadlineAt),
      open().create(ctx, { machineKey, lifetimeDeadlineAt }),
    ]);
    expect(atOnce).toEqual(ref);
    expect(await create(machineKey, lifetimeDeadlineAt)).toEqual(ref);
    expect(await adapter.get(ctx, ref)).toMatchObject({ ref, state: 'running' });
    expect((await list()).map(({ ref: { machineKey: key } }) => key)).toEqual([machineKey]);
    await expect(adapter.pause(ctx, ref)).rejects.toThrow(ComputeUnsupportedError);
    await destroy(ref);
    expect(await adapter.get(ctx, ref)).toBeNull();
    expect(await list()).toEqual([]);
    await adapter.destroy(ctx, ref);
  });

  // Nothing looks at the sandbox in between, because that might count as activity.
  it(
    'is destroyed by Railway when idle, which the re-armed backstop delays',
    { timeout: 1_200_000 },
    async () => {
      const ref = await create(`${runId}-idle:1`, new Date());
      await sleep(3 * 60_000);
      const { firesAt } = await adapter.rearmBackstop(ctx, ref, new Date());
      const minutes = ((firesAt?.getTime() ?? 0) - Date.now()) / 60_000;
      log('rearm', { minutes: Math.round(minutes) });
      expect(minutes).toBeGreaterThan(4.9);
      expect(minutes).toBeLessThan(6.1);
      // Past what the creation alone allowed.
      await sleep((minutes - 1) * 60_000);
      const alive = await adapter.get(ctx, ref);
      log('idle-after-rearm', {
        sinceCreateMs: Date.now() - (born.get(ref.providerId) ?? 0),
        state: alive?.state,
      });
      expect(alive?.state).toBe('running');
      await sleep(3 * 60_000);
      const later = await adapter.get(ctx, ref);
      log('idle-after-deadline', {
        pastMs: Date.now() - (firesAt?.getTime() ?? 0),
        state: later?.state ?? null,
      });
      if (later) {
        // The look before counted as activity.
        await sleep((minutes + 1) * 60_000);
        log('idle-after-second-deadline', { state: (await adapter.get(ctx, ref))?.state ?? null });
      }
      expect(await adapter.get(ctx, ref)).toBeNull();
      billedMs += Date.now() - (born.get(ref.providerId) ?? Date.now());
    },
  );
});

describe('a runtime on Railway, with its control plane in the same sandbox', () => {
  const runtimeToken = `synthetic-${runId}-token-0001`;
  let ref: MachineRef;
  let shell: MachineShell | undefined;
  const machine = insideMachine(() =>
    Promise.resolve((shell ??= client.shell(environmentId, ref.providerId))),
  );
  const boot = { controlPlaneUrl: machine.controlPlaneUrl, token: runtimeToken, runtimeVersion: 'live-test' };

  it('installs and starts the runtime, which connects and runs a turn', async () => {
    const since = Date.now();
    ref = await create(`${runId}-b:1`);
    await timed('stub', () => machine.uploadStub());
    await machine.startStub();
    const report = await timed('bootstrap', () => adapter.bootstrap(ctx, ref, boot));
    log('bootstrap-steps', { ...report });
    expect(report.started).toBe(true);
    expect((await machine.firstHello()).frame.token).toBe(runtimeToken);
    log('create-to-hello', { ms: Date.now() - since });
    const { seqs, answer } = await machine.turn(TURNS[0], 'hello from a real machine');
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    expect(answer).toContain('hello from a real machine');
  });

  it('runs it as its own user, with the token in no command line and no file', async () => {
    expect(await machine.exposure(runtimeToken)).toEqual(HIDDEN);
  });

  it('leaves a running runtime alone when the bootstrap is repeated', async () => {
    const pid = await machine.runtimePid();
    expect(await timed('bootstrap-noop', () => adapter.bootstrap(ctx, ref, boot))).toEqual({
      started: false,
      timings: {},
    });
    expect(await machine.runtimePid()).toBe(pid);
  });

  it('follows a command that takes longer than the gateway waits', async () => {
    const direct = client.shell(environmentId, ref.providerId);
    const outcome = await timed('slow-command', () =>
      direct.run(
        { command: 'echo first; sleep 75; echo "$LAST"; echo problem >&2; exit 3', env: { LAST: 'last' } },
        120_000,
      ),
    );
    expect(outcome).toMatchObject({ exitCode: 3 });
    expect(outcome.stdout.split(/\s+/).filter(Boolean)).toEqual(['first', 'last']);
    expect(outcome.stderr.trim()).toBe('problem');
  });

  it('replaces the runtime for a new token and installs harness CLIs', async () => {
    const pid = await machine.runtimePid();
    const next = { ...boot, token: `synthetic-${runId}-token-0002` };
    const report = await timed('bootstrap-harnesses', () =>
      adapter.bootstrap(context({ harnesses: HARNESSES }), ref, next),
    );
    log('harness-steps', { ...report });
    expect(await machine.runtimePid()).not.toBe(pid);
    await until('the new hello', 30_000, async () =>
      (await machine.hellos()).at(-1)?.frame.token === next.token ? true : undefined,
    );
    const versions = await machine.harnessVersions();
    for (const { version } of HARNESSES) expect(versions).toContain(version);
    expect((await machine.turn(TURNS[1], 'with another token')).answer).toContain('with another token');
  });

  it('is destroyed completely', async () => {
    await destroy(ref);
    expect(await adapter.get(ctx, ref)).toBeNull();
  });
});
