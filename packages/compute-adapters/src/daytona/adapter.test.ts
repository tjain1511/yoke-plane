import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ComputeAdapter, MachineObservation, ProviderContext } from '../adapter.ts';
import {
  ComputeNotAllowedError,
  ComputeRejectedError,
  ComputeTimeoutError,
  MachineNotFoundError,
  MachineNotRunningError,
} from '../errors.ts';
import { getComputeAdapter } from '../registry.ts';
import { createDaytonaAdapter, type DaytonaTiming } from './adapter.ts';
import { API_KEY, FakeDaytona, MAX_DISK_MIB, MAX_MEMORY_MIB } from './fake-server.ts';

const KEY = '0193f3a0-0000-7000-8000-00000000aaaa:1';
const TOKEN = 'synthetic-runtime-token-0001';
const HOUR = 3_600_000;
const MARGIN = 300_000;

let daytona: FakeDaytona;
let adapter: ComputeAdapter;
let directory: string;
let time: number;

const context = (config: Record<string, unknown> = {}, apiKey = API_KEY): ProviderContext => ({
  profile: { id: 'p1', kind: 'daytona', config: { baseUrl: daytona.url, ...config } },
  credentials: { apiKey },
});
const open = (platformId = 'test', timing: Partial<DaytonaTiming> = {}) =>
  createDaytonaAdapter({
    platformId,
    runtimeBundle: join(directory, 'main.mjs'),
    now: () => new Date(time),
    timing: {
      callTimeoutMs: 500,
      retryDelayMs: 1,
      pollMs: 2,
      transitionMs: 1_000,
      searchLagMs: 500,
      ...timing,
    },
  });
const deadline = () => new Date(time + HOUR);
const create = (ctx = context(), machineKey = KEY) =>
  adapter.create(ctx, { machineKey, lifetimeDeadlineAt: deadline() });
const only = () => {
  const [sandbox, ...others] = [...daytona.sandboxes.values()];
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
  directory = await mkdtemp(join(tmpdir(), 'yoke-daytona-'));
  await writeFile(join(directory, 'main.mjs'), 'synthetic runtime');
  daytona = await FakeDaytona.start();
  time = Date.parse('2026-12-29T00:00:00Z');
  daytona.now = () => new Date(time);
  adapter = open();
});
afterEach(async () => {
  await daytona.close();
  await rm(directory, { recursive: true, force: true });
});

describe('create', () => {
  it('sends labels, resources and the backstop, and waits until the sandbox runs', async () => {
    const config = {
      region: 'us',
      cpu: 2,
      memoryMib: 4096,
      diskMib: 8192,
      networkPolicy: { allowDomains: ['api.example.test'] },
    };
    const ref = await create(context(config));
    expect(ref).toEqual({ machineKey: KEY, providerId: only().id });
    expect(only().status).toBe('running');
    expect(only().request).toEqual({
      labels: { 'yoke-machine': KEY, 'yoke-platform': 'test' },
      persistent: true,
      region_id: 'us',
      cpu: 2,
      memory_mib: 4096,
      disk_mib: 8192,
      network_policy: { allow_domains: ['api.example.test'] },
      lifecycle_policy: {
        timeout_seconds: 3900,
        on_timeout: 'delete',
        idle_expiry_seconds: -1,
        wake_on_request: false,
      },
      wait_seconds: 0,
    });
    expect(daytona.calls.find(({ method }) => method === 'POST')?.headers['idempotency-key']).toBe(KEY);
  });

  it.each(['lose-answer', 'drop', 'hang', 429, 503] as const)(
    'makes one sandbox when the call meets: %s',
    async (fault) => {
      daytona.failNext('POST', /^\/sandboxes$/, fault);
      await create();
      expect(only().status).toBe('running');
    },
  );

  it('returns the same sandbox to a later attempt, although its backstop is shorter', async () => {
    const lifetimeDeadlineAt = deadline();
    daytona.searchLagMs = 50;
    const first = await adapter.create(context(), { machineKey: KEY, lifetimeDeadlineAt });
    time += 5_000;
    expect(await adapter.create(context(), { machineKey: KEY, lifetimeDeadlineAt })).toEqual(first);
    expect(daytona.sandboxes.size).toBe(1);
  });

  it('can be repeated when the sandbox is slow to start', async () => {
    daytona.transitionMs = 100;
    adapter = open('test', { transitionMs: 20 });
    await expect(create()).rejects.toThrow(ComputeTimeoutError);
    await expect.poll(() => only().status).toBe('running');
    expect((await create()).providerId).toBe(only().id);
  });

  it("reports what Daytona refuses, in Daytona's words", async () => {
    daytona.failNext('POST', /^\/sandboxes$/, 403);
    const error = await failure(create());
    expect(error).toBeInstanceOf(ComputeRejectedError);
    expect(error.message).toBe('Daytona POST /sandboxes answered 403 (INJECTED: an injected fault)');
    expect(daytona.sandboxes.size).toBe(0);
  });

  it.each([
    [{ memoryMib: MAX_MEMORY_MIB + 1 }, `memory_max_mib cap ${String(MAX_MEMORY_MIB)}`],
    [{ cpuMax: 65 }, 'cores_max 65 out of range [0.5, 64]'],
    [{ diskMaxMib: 1_048_576 }, `plan limit of ${String(MAX_DISK_MIB)} MiB of disk`],
  ])('says which limit of the account %o exceeds, and leaves nothing behind', async (config, limit) => {
    const error = await failure(create(context(config)));
    expect(error).toBeInstanceOf(ComputeRejectedError);
    expect(error.message).toContain('The account at Daytona does not allow this machine: ');
    expect(error.message).toContain(limit);
    expect(daytona.sandboxes.size).toBe(0);
  });

  it('does not take a limit of the plan for a busy moment', async () => {
    const limit = { status: 429, code: 'LIMIT_EXCEEDED', message: 'at most 100 concurrent sandboxes' };
    for (let attempt = 0; attempt < 4; attempt++) daytona.failNext('POST', /^\/sandboxes$/, limit);
    const error = await failure(create());
    expect(error).toBeInstanceOf(ComputeRejectedError);
    expect(error.message).toContain('does not allow this machine: at most 100 concurrent sandboxes');
  });

  it('asks for the most that a machine may use, and says how large it is', async () => {
    const config = { cpu: 2, cpuMax: 64, memoryMib: 4096, memoryMaxMib: 32_768, diskMaxMib: MAX_DISK_MIB };
    const ref = await create(context(config));
    expect(only().request).toMatchObject({
      ...{ cpu: 2, cores_max: 64, memory_mib: 4096, memory_max_mib: 32_768, disk_max_mib: MAX_DISK_MIB },
    });
    expect(await adapter.size(context(config), ref)).toEqual({
      vcpus: 128,
      memoryMib: 32_768,
      diskMib: MAX_DISK_MIB,
      guaranteed: { vcpus: 4, memoryMib: 4096 },
    });
  });

  it('says how large a machine is for which no size was chosen', async () => {
    expect(await adapter.size(context(), await create())).toEqual({
      vcpus: 32,
      memoryMib: MAX_MEMORY_MIB,
      diskMib: 262_144,
      guaranteed: { vcpus: 2, memoryMib: 2048 },
    });
  });

  it('does not take another conflict for a repeated request', async () => {
    daytona.failNext('POST', /^\/sandboxes$/, 409);
    const error = await failure(create());
    expect(error).toBeInstanceOf(ComputeRejectedError);
    expect(error.message).toContain('an injected fault');
    expect(daytona.count('GET', /search/)).toBe(0);
  });

  it('leaves nothing behind when the sandbox fails to start', async () => {
    daytona.startsAs = 'failed';
    await expect(create()).rejects.toThrow(/could not start the sandbox: boot_timed_out/);
    expect(only().status).toBe('deleted');
  });

  it('limits the backstop to what Daytona allows', async () => {
    await adapter.create(context(), { machineKey: KEY, lifetimeDeadlineAt: new Date(time + 168 * HOUR) });
    expect(only().timeoutSeconds).toBe(86_400);
  });
});

describe('get and list', () => {
  it.each([
    ['queued', 'created'],
    ['pending', 'created'],
    ['assigned', 'created'],
    ['booting', 'created'],
    ['running', 'running'],
    ['pausing', 'running'],
    ['paused', 'paused'],
    ['stopping', 'stopped'],
    ['stopped', 'stopped'],
    ['deleting', 'stopped'],
    ['failed', 'stopped'],
    ['lost', 'stopped'],
    ['something-new', 'running'],
  ])('reads %s as %s', async (status, state) => {
    const ref = await create();
    daytona.set(ref.providerId, status);
    expect(await adapter.get(context(), ref)).toEqual({ ref, state, createdAt: new Date(time) });
  });

  it('reads a deleted sandbox and an unknown one as gone', async () => {
    const ref = await create();
    daytona.set(ref.providerId, 'deleted');
    expect(await adapter.get(context(), ref)).toBeNull();
    expect(await adapter.get(context(), { ...ref, providerId: 'sbx_none' })).toBeNull();
  });

  it("lists every page of this platform's machines and no one else's", async () => {
    daytona.pageSize = 2;
    const keys = Array.from({ length: 5 }, (_, i) => `s:${String(i + 1)}`);
    for (const key of keys) await create(context(), key);
    await open('other').create(context(), { machineKey: 'other:1', lifetimeDeadlineAt: deadline() });
    expect((await list()).map(({ ref }) => ref.machineKey).sort()).toEqual(keys);
    expect((await list(open('other'))).map(({ ref }) => ref.machineKey)).toEqual(['other:1']);
  });
});

describe('pause and resume', () => {
  it('waits for the state, can be repeated, and arms the backstop again', async () => {
    const lifetimeDeadlineAt = deadline();
    const ref = await create();
    await adapter.pause(context(), ref);
    expect(only().status).toBe('paused');
    await adapter.pause(context(), ref);

    time += HOUR / 2;
    const backstop = await adapter.resume(context(), ref, lifetimeDeadlineAt);
    expect(only().status).toBe('running');
    // Without the adapter it would be the time of the resume plus the original 3900 seconds.
    expect(backstop).toEqual({ firesAt: new Date(lifetimeDeadlineAt.getTime() + MARGIN) });
    expect(only().timeoutAt).toEqual(backstop.firesAt);
    expect(await adapter.resume(context(), ref, lifetimeDeadlineAt)).toEqual(backstop);
    expect(daytona.count('POST', /resume$/)).toBe(1);
  });

  it('resumes even if Daytona refuses to move the timer, and says so', async () => {
    const ref = await create();
    await adapter.pause(context(), ref);
    daytona.failNext('PATCH', /lifecycle-policy$/, 400);
    const backstop = await adapter.resume(context(), ref, deadline());
    expect(backstop).toEqual({
      firesAt: only().timeoutAt,
      refused: expect.stringContaining('an injected fault') as unknown,
    });
    expect(only().status).toBe('running');
  });

  it('tells a machine that is gone from one in which nothing runs', async () => {
    const ref = await create();
    daytona.set(ref.providerId, 'stopped');
    await expect(adapter.pause(context(), ref)).rejects.toThrow(MachineNotRunningError);
    await expect(adapter.resume(context(), ref, deadline())).rejects.toThrow(MachineNotRunningError);
    daytona.set(ref.providerId, 'deleted');
    await expect(adapter.pause(context(), ref)).rejects.toThrow(MachineNotFoundError);
    await expect(adapter.resume(context(), ref, deadline())).rejects.toThrow(MachineNotFoundError);
    await expect(adapter.rearmBackstop(context(), ref, deadline())).rejects.toThrow(MachineNotFoundError);
  });

  it('does not repeat a pause whose outcome is unknown', async () => {
    const ref = await create();
    daytona.failNext('POST', /pause$/, 'lose-answer');
    await expect(adapter.pause(context(), ref)).rejects.toThrow(ComputeTimeoutError);
    expect(daytona.count('POST', /pause$/)).toBe(1);
    await adapter.pause(context(), ref);
    expect(only().status).toBe('paused');
    expect(daytona.count('POST', /pause$/)).toBe(1);
  });
});

describe('destroy', () => {
  it('returns once the sandbox is gone, more than once, whatever the search still shows', async () => {
    const ref = await create();
    daytona.searchLagMs = 100;
    daytona.failNext('DELETE', /./, 'lose-answer');
    await adapter.destroy(context(), ref);
    expect(await adapter.get(context(), ref)).toBeNull();
    expect(await list()).toHaveLength(1);
    await expect.poll(() => list()).toEqual([]);
    await adapter.destroy(context(), ref);
    await adapter.destroy(context(), { ...ref, providerId: 'sbx_none' });
  });

  it('does not claim success while the sandbox is still there', async () => {
    const ref = await create();
    daytona.transitionMs = 60_000;
    adapter = open('test', { transitionMs: 20 });
    await expect(adapter.destroy(context(), ref)).rejects.toThrow(/still deleting/);
  });
});

describe('calls to Daytona', () => {
  it('repeats reads after errors, and gives up in the end', async () => {
    const ref = await create();
    for (const fault of ['drop', 502, 429] as const) daytona.failNext('GET', /sbx_/, fault);
    expect((await adapter.get(context(), ref))?.state).toBe('running');
    for (let i = 0; i < 4; i++) daytona.failNext('GET', /sbx_/, 503);
    await expect(adapter.get(context(), ref)).rejects.toThrow(ComputeTimeoutError);
  });

  it('never shows the key, even if Daytona repeats it', async () => {
    const wrong = 'synthetic-wrong-key-0002';
    const error = await failure(create(context({}, wrong)));
    expect(error).toBeInstanceOf(ComputeRejectedError);
    expect(error.message).toContain('invalid key Bearer [redacted]');
    expect(error.stack).not.toContain(wrong);
    expect(await adapter.validateProfile(context({}, wrong))).toEqual({
      ok: false,
      problems: [expect.not.stringContaining(wrong)],
    });
  });

  it('needs a platform ID, so that installations cannot destroy the machines of each other', () => {
    const settings = { runtimeBundle: 'x' };
    expect(() => getComputeAdapter('daytona', { daytona: settings })).toThrow(ComputeNotAllowedError);
    expect(() => getComputeAdapter('daytona')).toThrow(ComputeNotAllowedError);
  });
});

describe('validateProfile and capabilities', () => {
  it('accepts a good profile without creating anything', async () => {
    const config = { region: 'us', apiKeyEnv: 'DAYTONA_API_KEY' };
    expect(await adapter.validateProfile(context(config))).toEqual({ ok: true });
    expect(daytona.calls.filter(({ method }) => method !== 'GET')).toEqual([]);
  });

  it('names every problem', async () => {
    const config = { region: 'mars', cpu: 65, memoryMib: MAX_MEMORY_MIB + 1 };
    expect(await adapter.validateProfile(context(config))).toEqual({
      ok: false,
      problems: [
        expect.stringContaining('region'),
        expect.stringContaining('cpu'),
        expect.stringContaining('memoryMib'),
      ],
    });
    const closed = await adapter.validateProfile(context({ region: 'closed' }));
    expect(closed).toMatchObject({ problems: [expect.stringContaining('no new sandboxes')] });
    expect(await adapter.validateProfile(context({ cpu: 'many', typo: 1 }, ''))).toEqual({
      ok: false,
      problems: [
        expect.stringContaining('cpu'),
        expect.stringContaining('typo'),
        expect.stringContaining('API key'),
      ],
    });
  });

  it("uses the account's limits, or the documented ones when it may not read them", async () => {
    const known = await adapter.capabilities(context());
    expect(known).toMatchObject({ maxLifetimeSeconds: 86_400, maxMemoryMib: MAX_MEMORY_MIB });
    await adapter.capabilities(context());
    expect(daytona.count('GET', /limits$/)).toBe(1);
    daytona.limitsStatus = 403;
    expect(await open().capabilities(context())).toMatchObject({
      isolation: 'microvm',
      pause: 'memory',
      maxLifetimeSeconds: 86_400,
      maxMemoryMib: 131_072,
    });
  });

  it('says which harnesses machines have, unless the image decides', async () => {
    const harnesses = [{ kind: 'codex', version: '1.2.3' }];
    expect(await adapter.capabilities(context({ harnesses }))).toMatchObject({ harnesses: ['codex'] });
    expect(await adapter.capabilities(context())).toMatchObject({ harnesses: [] });
    expect(await adapter.capabilities(context({ image: 'example/agent:1' }))).toMatchObject({
      harnesses: null,
    });
  });
});

describe('bootstrap', () => {
  const boot = { controlPlaneUrl: 'https://plane.example.test', token: TOKEN, runtimeVersion: '1' };
  const execs = () => daytona.calls.filter(({ path }) => path.includes('/processes'));

  it('uploads the runtime and starts it, with the token only in the environment', async () => {
    const ref = await create();
    daytona.onExec = ({ env }) => ({
      exitCode: 0,
      stdout: env['TOKEN'] ? 'timing node 4200\ntiming start 1100\nstarted\n' : 'missing\n',
    });
    const config = { harnesses: [{ kind: 'codex', version: '0.179.0' }] };
    expect(await adapter.bootstrap(context(config), ref, boot)).toEqual({
      started: true,
      timings: { upload: expect.any(Number) as unknown, node: 4200, start: 1100 },
    });
    const [upload] = [...daytona.uploads];
    expect(upload?.[0]).toMatch(/^\/tmp\/yoke-runtime-[0-9a-f]{64}\.mjs$/);
    expect(upload?.[1].toString()).toContain('synthetic runtime');
    for (const { path, body } of execs()) {
      expect(path).not.toContain(TOKEN);
      const request = JSON.parse(body) as { shellCommand: string; env: Record<string, string> };
      expect(request.shellCommand).not.toContain(TOKEN);
    }
    const { env } = JSON.parse(execs().at(-1)?.body ?? '') as { env: Record<string, string> };
    expect(env).toMatchObject({ TOKEN, HARNESSES: '@openai/codex@0.179.0', NODE_VERSION: '22.24.0' });
  });

  it('changes nothing when the runtime with this token runs', async () => {
    const ref = await create();
    daytona.onExec = () => ({ exitCode: 0, stdout: 'running\n' });
    expect(await adapter.bootstrap(context(), ref, boot)).toEqual({ started: false, timings: {} });
    expect(execs()).toHaveLength(1);
    expect(daytona.uploads.size).toBe(0);
  });

  it('starts an installed runtime again without uploading it', async () => {
    const ref = await create();
    daytona.onExec = ({ env }) => ({ exitCode: 0, stdout: env['TOKEN'] ? 'started\n' : 'installed\n' });
    expect(await adapter.bootstrap(context(), ref, boot)).toEqual({ started: true, timings: {} });
    expect(daytona.uploads.size).toBe(0);
  });

  it('reports why it failed, without the token', async () => {
    const ref = await create();
    daytona.onExec = ({ env }) =>
      env['TOKEN']
        ? { exitCode: 1, stderr: `bad token ${TOKEN}\nthe runtime ended at once\n` }
        : { exitCode: 0, stdout: 'installed\n' };
    const error = await failure(adapter.bootstrap(context(), ref, boot));
    expect(error.message).toContain('the runtime ended at once');
    expect(error.message).not.toContain(TOKEN);
    daytona.onExec = () => ({ exitCode: null });
    await expect(adapter.bootstrap(context(), ref, boot)).rejects.toThrow(ComputeTimeoutError);
  });

  it('needs a running machine', async () => {
    const ref = await create();
    daytona.set(ref.providerId, 'paused');
    await expect(adapter.bootstrap(context(), ref, boot)).rejects.toThrow(MachineNotRunningError);
    daytona.set(ref.providerId, 'deleted');
    await expect(adapter.bootstrap(context(), ref, boot)).rejects.toThrow(MachineNotFoundError);
  });

  it('waits for a sandbox that ran a moment ago, and says what was missing', async () => {
    const ref = await create();
    daytona.onExec = () => ({ exitCode: 0, stdout: 'running\n' });
    daytona.nextViews.push(
      { status: 'booting' },
      // One that the adapter does not know.
      { status: 'warming' },
      { toolbox_proxy_url: null },
      { toolbox_proxy_url: null },
    );
    expect(await adapter.bootstrap(context(), ref, boot)).toEqual({
      started: false,
      timings: { ready: expect.any(Number) as unknown },
      waitedFor: [
        'Daytona says that it is booting',
        'Daytona says that it is warming',
        'Daytona does not name its toolbox address yet',
      ],
    });
    expect(daytona.nextViews).toEqual([]);
  });

  it('gives up in time, so that the caller can try again, and says what is still missing', async () => {
    const ref = await create();
    adapter = open('test', { readyMs: 20 });
    daytona.nextViews.push(...Array.from({ length: 1_000 }, () => ({ toolbox_proxy_url: null })));
    const error = await failure(adapter.bootstrap(context(), ref, boot));
    expect(error).toBeInstanceOf(ComputeTimeoutError);
    expect(error.message).toContain('does not name its toolbox address');
    expect(execs()).toEqual([]);
  });

  it('sends valid shell scripts', async () => {
    const ref = await create();
    daytona.onExec = ({ env }) => ({ exitCode: 0, stdout: env['TOKEN'] ? 'started' : 'missing' });
    await adapter.bootstrap(context(), ref, boot);
    for (const { body } of execs()) {
      const { shellCommand } = JSON.parse(body) as { shellCommand: string };
      execFileSync('sh', ['-n'], { input: shellCommand });
    }
    expect(execs()).toHaveLength(2);
  });
});
