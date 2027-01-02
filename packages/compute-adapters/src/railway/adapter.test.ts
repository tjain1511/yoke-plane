import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { RailwayProviderConfig } from '@yoke/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ComputeAdapter, MachineObservation, ProviderContext } from '../adapter.ts';
import {
  ComputeNotAllowedError,
  ComputeRejectedError,
  ComputeTimeoutError,
  ComputeUnsupportedError,
  MachineNotFoundError,
  MachineNotRunningError,
} from '../errors.ts';
import { getComputeAdapter } from '../registry.ts';
import { createRailwayAdapter, type RailwayTiming } from './adapter.ts';
import { RailwayConfig } from './config.ts';
import { ENVIRONMENT_ID, FakeRailway, PROJECT_ID, RAILWAY_TOKEN } from './fake-server.ts';

const KEY = '0193f3a0-0000-7000-8000-00000000aaaa:1';
const TOKEN = 'synthetic-runtime-token-0001';
const HOUR = 3_600_000;

let railway: FakeRailway;
let adapter: ComputeAdapter;
let directory: string;
let time: number;

const context = (config: Record<string, unknown> = {}, token = RAILWAY_TOKEN): ProviderContext => ({
  profile: { id: 'p1', kind: 'railway', config: { projectId: PROJECT_ID, ...config } },
  credentials: { token },
});
const open = (platformId = 'test', timing: Partial<RailwayTiming> = {}) =>
  createRailwayAdapter({
    platformId,
    runtimeBundle: join(directory, 'main.mjs'),
    now: () => new Date(time),
    baseUrl: railway.url,
    timing: {
      callTimeoutMs: 500,
      retryDelayMs: 1,
      pollMs: 2,
      transitionMs: 1_000,
      searchLagMs: 200,
      ...timing,
    },
  });
const deadline = () => new Date(time + HOUR);
const create = (ctx = context(), machineKey = KEY, from = adapter) =>
  from.create(ctx, { machineKey, lifetimeDeadlineAt: deadline() });
const live = () => [...railway.sandboxes.values()].filter(({ status }) => status !== 'DESTROYED');
const only = () => {
  const [sandbox, ...others] = live();
  if (!sandbox || others.length > 0) throw new Error('expected exactly one sandbox');
  return sandbox;
};
async function list(from = adapter): Promise<MachineObservation[]> {
  const machines: MachineObservation[] = [];
  for await (const machine of from.list(context())) machines.push(machine);
  return machines;
}
const failure = async (promise: Promise<unknown>): Promise<Error> => {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof Error)) throw new Error('expected a failure');
  return error;
};

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'yoke-railway-'));
  await writeFile(join(directory, 'main.mjs'), 'synthetic runtime');
  railway = await FakeRailway.start();
  time = Date.parse('2026-12-29T00:00:00Z');
  adapter = open();
});
afterEach(async () => {
  await railway.close();
  await rm(directory, { recursive: true, force: true });
});

describe('create', () => {
  it('names the sandbox after platform and machine, sets the backstop, and waits until it runs', async () => {
    const ref = await create(context({ cpu: 1, memoryMib: 1024, region: 'us-west2' }));
    expect(ref).toEqual({ machineKey: KEY, providerId: only().id });
    expect(only().status).toBe('RUNNING');
    expect(only().input).toEqual({
      environmentId: ENVIRONMENT_ID,
      name: expect.stringMatching(/^yoke-[0-9a-f]{10}-0193f3a0-0000-7000-8000-00000000aaaa\.1$/) as unknown,
      networkIsolation: 'ISOLATED',
      destroyAfterIdleMinutes: 65,
      region: 'us-west2',
      resources: { cpu: 1, memoryGB: 1.073741824 },
    });
  });

  it('says how large the sandbox is: as asked, or as the plan gives', async () => {
    const ref = await create();
    expect(await adapter.size(context({ cpu: 1, memoryMib: 1024 }), ref)).toEqual({
      ...{ vcpus: 1, memoryMib: 1024, diskMib: null },
    });
    expect(await adapter.size(context(), ref)).toEqual({ vcpus: 2, memoryMib: 1907, diskMib: null });
    railway.limits = null;
    expect(await open().size(context(), ref)).toBeNull();
  });

  it('limits the backstop to what the plan allows', async () => {
    await adapter.create(context(), { machineKey: KEY, lifetimeDeadlineAt: new Date(time + 1000 * HOUR) });
    expect(only().input['destroyAfterIdleMinutes']).toBe(43_200);
  });

  it.each(['lose-answer', 'drop', 429, 503] as const)(
    'makes one sandbox when the call meets: %s',
    async (fault) => {
      railway.failNext('sandboxCreate', fault);
      await create();
      expect(only().status).toBe('RUNNING');
    },
  );

  it('returns the same sandbox to a later attempt', async () => {
    const ref = await create();
    time += 60_000;
    expect(await create()).toEqual(ref);
    expect(railway.count('sandboxCreate')).toBe(1);
  });

  it('makes one sandbox when several workers do it at once', async () => {
    const refs = await Promise.all([
      create(),
      create(context(), KEY, open()),
      create(context(), KEY, open()),
    ]);
    expect(new Set(refs.map(({ providerId }) => providerId))).toEqual(new Set([only().id]));
  });

  it('keeps the oldest, should Railway ever accept a name twice', async () => {
    railway.allowDuplicates = true;
    railway.transitionMs = 30;
    const refs = await Promise.all([create(), create(context(), KEY, open())]);
    expect(railway.sandboxes.size).toBe(2);
    expect(new Set(refs.map(({ providerId }) => providerId))).toEqual(new Set([only().id]));
    expect(only().id).toBe('sb-0001');
  });

  it('gives a key a new sandbox after the old one was destroyed', async () => {
    const ref = await create();
    await adapter.destroy(context(), ref);
    expect((await create()).providerId).not.toBe(ref.providerId);
  });

  it("reports what Railway refuses, in Railway's words", async () => {
    const error = await failure(create(context({ memoryMib: 4096 })));
    expect(error).toBeInstanceOf(ComputeRejectedError);
    expect(error.message).toContain('The account at Railway does not allow this machine: memoryGB must be');
    expect(error.message).toContain('at most 2 GB');
    const cpu = await failure(create(context({ cpu: 8 })));
    expect(cpu.message).toContain(
      'does not allow this machine: cpu must be greater than 0 and at most 2 vCPU',
    );
    expect(railway.sandboxes.size).toBe(0);
  });

  it('leaves nothing behind when the sandbox fails to start', async () => {
    railway.startsAs = 'FAILED';
    await expect(create()).rejects.toThrow(/could not start the sandbox: IMAGE_NOT_FOUND/);
    expect(live()).toEqual([]);
  });

  it('refuses a key that does not fit into a name', async () => {
    for (const key of ['a.b:1', 'no-generation', `${'x'.repeat(60)}:1`]) {
      await expect(create(context(), key)).rejects.toThrow(ComputeRejectedError);
    }
  });
});

describe('get, list and destroy', () => {
  it.each([
    ['CREATING', 'created'],
    ['RUNNING', 'running'],
    ['SLEEPING', 'stopped'],
    ['FAILED', 'stopped'],
    ['DESTROYING', 'stopped'],
    ['SOMETHING_NEW', 'running'],
  ])('reads %s as %s', async (status, state) => {
    const ref = await create();
    only().status = status;
    expect(await adapter.get(context(), ref)).toMatchObject({ ref, state });
  });

  it("lists every page of this platform's machines and no one else's", async () => {
    railway.pageSize = 2;
    const keys = Array.from({ length: 5 }, (_, i) => `s:${String(i + 1)}`);
    for (const key of keys) await create(context(), key);
    await create(context(), 'other:1', open('other'));
    railway.add('yoke-something-else');
    expect((await list()).map(({ ref }) => ref.machineKey).sort()).toEqual(keys);
    expect((await list(open('other'))).map(({ ref }) => ref.machineKey)).toEqual(['other:1']);
  });

  it('does not take a part of the list for all of it', async () => {
    railway.pageSize = 1;
    for (const key of ['s:1', 's:2']) await create(context(), key);
    railway.losesCursor = true;
    await expect(list()).rejects.toThrow(ComputeTimeoutError);
  });

  it('returns once the sandbox is gone, more than once', async () => {
    const ref = await create();
    railway.failNext('sandboxDestroy', 'lose-answer');
    await adapter.destroy(context(), ref);
    expect(await adapter.get(context(), ref)).toBeNull();
    expect(await list()).toEqual([]);
    await adapter.destroy(context(), ref);
    await adapter.destroy(context(), { ...ref, providerId: 'none' });
  });

  it('never touches a sandbox that is not ours', async () => {
    const foreign = railway.add('precious');
    const ref = { machineKey: KEY, providerId: foreign.id };
    expect(await adapter.get(context(), ref)).toBeNull();
    await adapter.destroy(context(), ref);
    await expect(adapter.rearmBackstop(context(), ref, deadline())).rejects.toThrow(MachineNotFoundError);
    expect(foreign.status).toBe('RUNNING');
    expect(railway.count('sandboxDestroy') + railway.count('sandboxHeartbeat')).toBe(0);
  });

  it('does not claim success while the sandbox is still there', async () => {
    const ref = await create();
    railway.transitionMs = 60_000;
    await expect(open('test', { transitionMs: 20 }).destroy(context(), ref)).rejects.toThrow(/still there/);
  });
});

describe('the clocks', () => {
  it('cannot pause', async () => {
    const ref = await create();
    await expect(adapter.pause(context(), ref)).rejects.toThrow(ComputeUnsupportedError);
    await expect(adapter.resume(context(), ref, deadline())).rejects.toThrow(ComputeUnsupportedError);
  });

  it('starts the idle timer of Railway again, whose length is fixed', async () => {
    const ref = await create();
    time += HOUR / 2;
    const backstop = await adapter.rearmBackstop(context(), ref, deadline());
    expect(backstop).toEqual({ firesAt: new Date(time + 65 * 60_000) });
    expect(railway.count('sandboxHeartbeat')).toBe(1);
  });
});

describe('calls to Railway', () => {
  it('repeats after errors, and gives up in the end', async () => {
    const ref = await create();
    for (const fault of ['drop', 502, 429] as const) railway.failNext('sandbox', fault);
    expect((await adapter.get(context(), ref))?.state).toBe('running');
    for (let i = 0; i < 4; i++) railway.failNext('sandbox', 503);
    await expect(adapter.get(context(), ref)).rejects.toThrow(ComputeTimeoutError);
    railway.failNext('sandbox', 'Problem processing request');
    await expect(adapter.get(context(), ref)).rejects.toThrow(ComputeTimeoutError);
  });

  it('never shows the token, even if Railway repeats it', async () => {
    const wrong = 'synthetic-wrong-token-0002';
    const answer = await adapter.validateProfile(context({}, wrong));
    expect(answer).toEqual({ ok: false, problems: [expect.stringContaining('Not Authorized')] });
    expect(JSON.stringify(answer)).not.toContain(wrong);
  });

  it('needs a platform ID', () => {
    expect(() => getComputeAdapter('railway')).toThrow(ComputeNotAllowedError);
    expect(() => getComputeAdapter('railway', { railway: {} })).toThrow(ComputeNotAllowedError);
  });
});

describe('validateProfile and capabilities', () => {
  it('accepts a good profile without creating anything', async () => {
    expect(await adapter.validateProfile(context({ memoryMib: 1907, cpu: 2 }))).toEqual({ ok: true });
    expect(await adapter.validateProfile(context({ environmentId: ENVIRONMENT_ID }))).toEqual({ ok: true });
    expect(railway.sandboxes.size).toBe(0);
  });

  it('names every problem', async () => {
    expect(await adapter.validateProfile(context({ cpu: 4, memoryMib: 2048 }))).toEqual({
      ok: false,
      problems: ['cpu: at most 2 on this plan', 'memoryMib: at most 1907 MiB on this plan'],
    });
    for (const config of [{ environment: 'staging' }, { environmentId: PROJECT_ID }]) {
      expect(await adapter.validateProfile(context(config))).toMatchObject({
        problems: [expect.stringMatching(/^environment(Id)?: the project has no environment/)],
      });
    }
    expect(await adapter.validateProfile(context({ projectId: 'x', typo: 1 }, ''))).toEqual({
      ok: false,
      problems: [
        expect.stringContaining('projectId'),
        expect.stringContaining('typo'),
        expect.stringContaining('workspace token'),
      ],
    });
  });

  it("reports the plan's limits, or known ones when Railway does not say", async () => {
    railway.limits = {
      vms: { cpu: 8, memoryBytes: 8_000_000_000 },
      sandboxes: { maxIdleTimeoutMinutes: 60 },
    };
    expect(await adapter.capabilities(context())).toEqual({
      isolation: 'microvm',
      pause: 'none',
      maxLifetimeSeconds: 3600,
      egressPolicy: false,
      nestedContainers: true,
      privateNetworks: false,
      desktop: true,
      idempotency: 'unique-name',
      maxCpu: 8,
      maxMemoryMib: 7629,
      harnesses: [],
    });
    railway.limits = null;
    expect(await open().capabilities(context({ image: 'example/agent:1' }))).toMatchObject({
      maxCpu: 2,
      maxMemoryMib: 1907,
      harnesses: null,
    });
  });

  it('has the settings that the API accepts', () => {
    const full = {
      projectId: PROJECT_ID,
      environment: 'production',
      environmentId: ENVIRONMENT_ID,
      region: 'us-west2',
      image: 'example/agent:1',
      cpu: 1,
      memoryMib: 1024,
      desktop: 'always',
      harnesses: [{ kind: 'codex', version: '1.2.3' }],
    };
    expect(Object.keys(RailwayProviderConfig.shape).sort()).toEqual(Object.keys(full).sort());
    expect(RailwayConfig.parse(RailwayProviderConfig.parse(full))).toMatchObject(full);
    for (const wrong of [{ projectId: 'x' }, { memoryMib: 0 }, { node: {} }]) {
      expect(RailwayProviderConfig.safeParse({ ...full, ...wrong }).success).toBe(false);
    }
  });
});

describe('bootstrap', () => {
  const boot = { controlPlaneUrl: 'https://plane.example.test', token: TOKEN, runtimeVersion: '1' };
  const probed = (first: string) => {
    railway.onExec = ({ env }) => {
      if (env['TOKEN']) return { exitCode: 0, stdout: 'timing node 4200\ntiming start 1100\nstarted\n' };
      return { exitCode: 0, stdout: env['TOKEN_HASH'] ? `${first}\n` : '' };
    };
  };
  const starts = () => railway.execs.filter(({ env }) => env['TOKEN']);

  it('uploads the runtime in parts and starts it, with the token only in the environment', async () => {
    // Does not compress, so it needs several parts.
    const content = Buffer.from(Array.from({ length: 200_000 }, () => Math.floor(Math.random() * 256)));
    await writeFile(join(directory, 'main.mjs'), content);
    const ref = await create();
    probed('missing');
    expect(await adapter.bootstrap(context(), ref, boot)).toEqual({
      started: true,
      timings: { upload: expect.any(Number) as unknown, node: 4200, start: 1100 },
    });
    const parts = railway.execs.filter(({ env }) => env['PART']);
    expect(parts.length).toBeGreaterThan(2);
    for (const { command } of parts) expect(command.length).toBeLessThan(131_072);
    const encoded = parts
      .sort((a, b) => (a.env['PART'] ?? '').localeCompare(b.env['PART'] ?? ''))
      .map(({ command }) => /'([^']*)'/.exec(command)?.[1] ?? '');
    expect(gunzipSync(Buffer.from(encoded.join(''), 'base64')).equals(content)).toBe(true);

    expect(starts()).toHaveLength(1);
    // Renamed into place in one step, which it is not across file systems.
    expect(starts()[0]?.command).toContain('work=$(mktemp -d /opt/yoke/');
    expect(starts()[0]?.env).toMatchObject({ TOKEN, PATH: expect.stringContaining('/usr/sbin') as unknown });
    for (const { command } of railway.execs) {
      expect(command).not.toContain(TOKEN);
      execFileSync('sh', ['-n'], { input: command });
    }
  });

  it('follows a command that outlives the first answer, and reads its output from the log', async () => {
    const ref = await create();
    probed('installed');
    railway.isSlow = ({ env }) => env['TOKEN'] !== undefined;
    railway.failNext('GET exec', 'drop');
    const report = await adapter.bootstrap(context(), ref, boot);
    expect(report).toEqual({ started: true, timings: { node: 4200, start: 1100 } });
    expect(railway.count('GET exec')).toBe(4);
  });

  it('changes nothing when the runtime with this token runs', async () => {
    const ref = await create();
    probed('running');
    expect(await adapter.bootstrap(context(), ref, boot)).toEqual({ started: false, timings: {} });
    expect(railway.execs).toHaveLength(1);
  });

  it('reports why it failed, without the token', async () => {
    const ref = await create();
    railway.onExec = ({ env }) =>
      env['TOKEN']
        ? { exitCode: 1, stderr: `bad token ${TOKEN}\nthe runtime ended at once\n` }
        : { exitCode: 0, stdout: 'installed\n' };
    const error = await failure(adapter.bootstrap(context(), ref, boot));
    expect(error.message).toContain('the runtime ended at once');
    expect(error.message).not.toContain(TOKEN);
    railway.onExec = () => ({ exitCode: -1, timedOut: true });
    await expect(adapter.bootstrap(context(), ref, boot)).rejects.toThrow(ComputeTimeoutError);
  });

  it('does not repeat a command whose outcome is unknown, but the caller may', async () => {
    const ref = await create();
    probed('installed');
    railway.failNext('POST exec', 'lose-answer');
    await expect(adapter.bootstrap(context(), ref, boot)).rejects.toThrow(ComputeTimeoutError);
    expect(railway.execs).toHaveLength(1);
    expect((await adapter.bootstrap(context(), ref, boot)).started).toBe(true);
  });

  it('waits for a sandbox that ran a moment ago, and says what was missing', async () => {
    const ref = await create();
    probed('running');
    railway.nextStatuses.push('CREATING', 'CREATING');
    expect(await adapter.bootstrap(context(), ref, boot)).toEqual({
      started: false,
      timings: { ready: expect.any(Number) as unknown },
      waitedFor: ['Railway says that it is CREATING'],
    });
  });

  it('needs a running machine', async () => {
    const ref = await create();
    only().status = 'SLEEPING';
    await expect(adapter.bootstrap(context(), ref, boot)).rejects.toThrow(MachineNotRunningError);
    only().status = 'DESTROYED';
    await expect(adapter.bootstrap(context(), ref, boot)).rejects.toThrow(MachineNotFoundError);
    expect(railway.execs).toEqual([]);
  });
});
