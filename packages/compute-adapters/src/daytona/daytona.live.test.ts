// Billable. Run it as described in docs/development/testing.md.
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { providerBackstopSeconds } from '@yoke/domain';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MachineRef, ProviderContext } from '../adapter.ts';
import { ComputeRejectedError } from '../errors.ts';
import { createDaytonaAdapter, PLATFORM_LABEL } from './adapter.ts';
import { DaytonaClient } from './client.ts';
import type { StubCommand } from '../live/control-plane-stub.ts';

const MAX_USD = 0.25;
/** List price of one core and 2 GiB, read on 2026-12-28. */
const USD_PER_SECOND = (0.101 + 2 * 0.0162) / 3600;
const LIFETIME_MS = 30 * 60_000;
const MARGIN_MS = 300_000;

const apiKey = process.env['DAYTONA_API_KEY'] ?? '';
const budget = Number(process.env['YOKE_LIVE_BUDGET_USD']);
const runId = `live-${Date.now().toString(36)}`;
const adapter = createDaytonaAdapter({
  platformId: runId,
  runtimeBundle: process.env['YOKE_RUNTIME_BUNDLE'] ?? '/opt/yoke/runtime/main.mjs',
});
const region = process.env['DAYTONA_REGION'];
const context = (config: Record<string, unknown> = {}, key = apiKey): ProviderContext => ({
  profile: { id: 'live', kind: 'daytona', config: { ...(region && { region }), ...config } },
  credentials: { apiKey: key },
});
const ctx = context();
const client = new DaytonaClient({
  baseUrl: 'https://api.daytona.com',
  apiKey: apiKey || 'missing',
  timeoutMs: 60_000,
  retryDelayMs: 500,
});

const log = (step: string, data: Record<string, unknown>) => {
  console.log(JSON.stringify({ step, ...data }));
};
async function timed<T>(step: string, action: () => Promise<T>): Promise<T> {
  const since = performance.now();
  const result = await action();
  log(step, { ms: Math.round(performance.now() - since) });
  return result;
}

interface RawSandbox {
  id: string;
  status: string;
  toolbox_proxy_url: string;
  region_id: string;
  lifecycle_policy: { timeout_at: string; timeout_seconds: number; idle_expiry_seconds: number | null };
}
const raw = async ({ providerId }: MachineRef): Promise<RawSandbox> =>
  (await client.call('GET', `/sandboxes/${providerId}`, { idempotent: true })).json as RawSandbox;
const timeoutAt = async (ref: MachineRef): Promise<number> =>
  Date.parse((await raw(ref)).lifecycle_policy.timeout_at);

async function search(labels: Record<string, string>): Promise<RawSandbox[]> {
  const query = new URLSearchParams({ labels: JSON.stringify(labels), limit: '200' });
  const { json } = await client.call('GET', `/sandboxes/search?${query.toString()}`, { idempotent: true });
  return (json as { sandboxes: RawSandbox[] }).sandboxes.filter(({ status }) => status !== 'deleted');
}
const ours = () => search({ [PLATFORM_LABEL]: runId });

let billedMs = 0;
const born = new Map<string, number>();
async function create(machineKey: string, lifetimeDeadlineAt = new Date(Date.now() + LIFETIME_MS)) {
  const ref = await timed('create', () => adapter.create(ctx, { machineKey, lifetimeDeadlineAt }));
  if (!born.has(ref.providerId)) born.set(ref.providerId, Date.now());
  return { ref, lifetimeDeadlineAt };
}
async function destroy(ref: MachineRef): Promise<void> {
  await timed('destroy', () => adapter.destroy(ctx, ref));
  billedMs += Date.now() - (born.get(ref.providerId) ?? Date.now());
}

beforeAll(() => {
  if (!(budget >= MAX_USD)) throw new Error(`needs YOKE_LIVE_BUDGET_USD of at least ${String(MAX_USD)}`);
  if (!apiKey) throw new Error('needs DAYTONA_API_KEY');
});
// Also after a failed test. What this misses, Daytona deletes at the backstop.
afterAll(async () => {
  if (!apiKey) return;
  for (const { id } of await ours()) await adapter.destroy(ctx, { machineKey: '', providerId: id });
  // The label search lags behind.
  let left = await ours();
  for (let attempt = 0; attempt < 30 && left.length > 0; attempt++) {
    await sleep(2_000);
    left = await ours();
  }
  log('sweep', {
    platform: runId,
    left: left.length,
    inProject: (await search({})).length,
    estimatedUsd: Number(((billedMs / 1000) * USD_PER_SECOND).toFixed(4)),
  });
  expect(left).toEqual([]);
});

describe('the adapter on Daytona', () => {
  it('validates a profile without provisioning', async () => {
    expect(await timed('validateProfile', () => adapter.validateProfile(ctx))).toEqual({ ok: true });
    const bad = await adapter.validateProfile(context({}, 'not-a-real-key'));
    expect(bad).toMatchObject({ ok: false, problems: [expect.stringContaining('401')] });
    const elsewhere = await adapter.validateProfile(context({ region: 'mars' }));
    expect(elsewhere).toMatchObject({ ok: false, problems: [expect.stringContaining('region')] });
    log('capabilities', { ...(await adapter.capabilities(ctx)) });
  });

  // Costs what one core and the memory in use cost, for about a minute.
  it('gives a machine the most that the account allows, and the machine has it', async () => {
    const { maxCpu, maxMemoryMib } = await adapter.capabilities(ctx);
    const { json } = await client.call('GET', '/api-keys/current', { idempotent: true });
    const { org_id: org } = (json as { context: { org_id: string } }).context;
    const { json: limits } = await client.call('GET', `/orgs/${org}/limits`, { idempotent: true });
    const diskMaxMib = (limits as { sandbox_resources: { max_disk_mib: number } }).sandbox_resources
      .max_disk_mib;
    const most = context({ cpuMax: maxCpu, memoryMaxMib: maxMemoryMib, diskMaxMib });
    expect(await adapter.validateProfile(most)).toEqual({ ok: true });

    const request = { machineKey: `${runId}-most:1`, lifetimeDeadlineAt: new Date(Date.now() + LIFETIME_MS) };
    const ref = await timed('create-most', () => adapter.create(most, request));
    born.set(ref.providerId, Date.now());
    const size = await adapter.size(most, ref);
    log('size-most', { ...size });
    expect(size).toMatchObject({ vcpus: maxCpu * 2, memoryMib: maxMemoryMib, diskMib: diskMaxMib });

    const { toolbox_proxy_url: toolbox } = await raw(ref);
    const run = async (shellCommand: string): Promise<string> => {
      const path = `${toolbox.replace(/\/$/, '')}/${ref.providerId}/processes?waitMs=90000&logs=text`;
      const body = { kind: 'exec', shellCommand, user: 'root', cwd: '/', timeoutMs: 90_000 };
      const answer = (await client.call('POST', path, { body, timeoutMs: 100_000 })).json;
      return (answer as { logs: { frames: { data: string }[] } }).logs.frames
        .map(({ data }) => data)
        .join('');
    };
    const [vcpus, disk] = (await run('nproc; df -m / | tail -1 | tr -s " " | cut -d" " -f2')).split(/\s+/);
    // A machine starts with little memory and gets more as it uses it, so it has to use it.
    const gib = Math.floor((maxMemoryMib / 1024) * 0.75);
    const used = await run(
      `head -c ${String(gib)}G /dev/zero | tail -c ${String(gib)}G | wc -c; grep MemTotal /proc/meminfo`,
    );
    log('machine-most', { vcpus, diskMib: disk, used });
    expect(Number(vcpus)).toBe(maxCpu * 2);
    expect(Number(disk)).toBeGreaterThan(diskMaxMib * 0.9);
    expect(used).toContain(String(gib * 1024 ** 3));
    await destroy(ref);
    expect(await adapter.get(ctx, ref)).toBeNull();
  }, 300_000);

  it('refuses resources above the limits', async () => {
    const request = { machineKey: `${runId}-big:1`, lifetimeDeadlineAt: new Date(Date.now() + LIFETIME_MS) };
    const attempt = adapter.create(context({ memoryMib: 10_000_000 }), request);
    const error: unknown = await attempt.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ComputeRejectedError);
    expect((error as Error).message).toContain('The account at Daytona does not allow this machine: ');
    log('refused', { message: (error as Error).message });
  });

  it('creates once per key, pauses, resumes with the backstop in place, and destroys', async () => {
    const machineKey = `${runId}-a:1`;
    const { ref, lifetimeDeadlineAt } = await create(machineKey);
    const createdAt = Date.now();
    // Later, so with a shorter backstop, which Daytona sees as another request with the same key.
    await sleep(2_000);
    const again = await create(machineKey, lifetimeDeadlineAt);
    expect(again.ref).toEqual(ref);

    expect(await adapter.get(ctx, ref)).toMatchObject({ ref, state: 'running' });
    const { region_id, lifecycle_policy: policy } = await raw(ref);
    log('created', { region: region_id, policy });
    expect(policy.idle_expiry_seconds).toBeNull();
    const target = lifetimeDeadlineAt.getTime() + MARGIN_MS;
    const before = await timeoutAt(ref);
    expect(Math.abs(before - target)).toBeLessThan(15_000);
    await expect
      .poll(
        async () => {
          const keys: string[] = [];
          for await (const machine of adapter.list(ctx)) keys.push(machine.ref.machineKey);
          return keys;
        },
        { timeout: 30_000, interval: 1_000 },
      )
      .toEqual([machineKey]);

    await timed('pause', () => adapter.pause(ctx, ref));
    expect((await adapter.get(ctx, ref))?.state).toBe('paused');
    await adapter.pause(ctx, ref);
    // Long enough to tell "deadline plus margin" from "time of the resume plus the first timeout".
    await sleep(Math.max(0, createdAt + 45_000 - Date.now()));
    const resumedAt = Date.now();
    const backstop = await timed('resume', () => adapter.resume(ctx, ref, lifetimeDeadlineAt));
    expect((await adapter.get(ctx, ref))?.state).toBe('running');
    const after = await timeoutAt(ref);
    log('backstop', {
      target: new Date(target),
      before: new Date(before),
      after: new Date(after),
      wouldHaveBeen: new Date(resumedAt + policy.timeout_seconds * 1000),
    });
    expect(backstop).toEqual({ firesAt: new Date(after) });
    expect(Math.abs(after - target)).toBeLessThan(5_000);

    // B3: may the timer reach past 24 hours after the machine was created?
    const week = await adapter.rearmBackstop(ctx, ref, new Date(Date.now() + 7 * 86_400_000));
    log('rearm-for-a-week', { firesAt: week.firesAt, refused: week.refused });
    expect(week.refused).toBeUndefined();
    expect(week.firesAt?.getTime()).toBeGreaterThan(createdAt + 86_400_000);
    expect(week.firesAt?.getTime()).toBeLessThan(
      Date.now() +
        1000 *
          providerBackstopSeconds(
            { createdAt: new Date(), maxLifetimeSeconds: 7 * 86_400 },
            new Date(),
            86_460,
          ),
    );
    await adapter.rearmBackstop(ctx, ref, lifetimeDeadlineAt);

    await destroy(ref);
    expect(await adapter.get(ctx, ref)).toBeNull();
    await adapter.destroy(ctx, ref);
    await timed('search-lag', () =>
      expect.poll(async () => (await ours()).length, { timeout: 60_000, interval: 1_000 }).toBe(0),
    );
  });
});

describe('a runtime on Daytona, with its control plane in the same sandbox', () => {
  const DIR = '/tmp/yoke-stub';
  const STUB_PORT = 8099;
  const T1 = '0193f3a0-0000-7000-8000-000000000001';
  const T2 = '0193f3a0-0000-7000-8000-000000000002';
  const T3 = '0193f3a0-0000-7000-8000-000000000003';
  const token = `synthetic-${runId}-token-0001`;
  const boot = {
    controlPlaneUrl: `http://127.0.0.1:${String(STUB_PORT)}`,
    token,
    runtimeVersion: 'live-test',
  };

  let ref: MachineRef;
  let toolbox: string;

  async function run(shellCommand: string): Promise<string> {
    const { json } = await client.call('POST', `${toolbox}/processes?waitMs=30000&logs=text`, {
      body: { kind: 'exec', user: 'root', cwd: '/', shellCommand, timeoutMs: 30_000 },
      timeoutMs: 45_000,
    });
    const { exitCode, logs } = json as {
      exitCode: number;
      logs?: { frames: { channel: string; data: string }[] };
    };
    const text = (logs?.frames ?? []).map(({ data }) => data).join('');
    if (exitCode !== 0) throw new Error(`[${String(exitCode)}] ${text.slice(-500)}`);
    return text.trim();
  }
  const upload = async (path: string, content: string): Promise<void> => {
    const form = () => {
      const data = new FormData();
      data.append('file', new Blob([content]), 'file');
      return data;
    };
    await client.call('POST', `${toolbox}/files/upload?path=${encodeURIComponent(path)}`, { form });
  };
  /** Waits for the Node.js that the bootstrap installs. */
  const startStub = () =>
    run(
      `mkdir -p ${DIR} && cd ${DIR} && touch frames.jsonl commands.jsonl && ` +
        `(setsid sh -c 'until [ -x "$(ls -d /opt/yoke/node-*/bin/node 2>/dev/null)" ]; do sleep 0.1; done; ` +
        `exec /opt/yoke/node-*/bin/node ${DIR}/stub.mjs ${DIR} ${String(STUB_PORT)}' >stub.log 2>&1 </dev/null &)`,
    );
  const command = (value: StubCommand) => run(`echo '${JSON.stringify(value)}' >> ${DIR}/commands.jsonl`);

  interface Recorded {
    at: number;
    connection: number;
    frame: {
      type: string;
      token?: string;
      turnId?: string;
      seq?: number;
      event?: { type: string; text?: string };
    };
  }
  const frames = async (): Promise<Recorded[]> =>
    (await run(`cat ${DIR}/frames.jsonl`))
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Recorded);
  const hellos = async () => (await frames()).filter(({ frame }) => frame.type === 'hello');

  /** Runs a turn and checks its events. */
  async function turn(turnId: string, input: string): Promise<void> {
    await command({ do: 'turn', turnId, input });
    const events = async () => (await frames()).filter(({ frame }) => frame.turnId === turnId);
    await expect
      .poll(async () => (await events()).at(-1)?.frame.event?.type, { timeout: 30_000, interval: 500 })
      .toBe('turn.completed');
    const seen = await events();
    expect(seen.map(({ frame }) => frame.seq)).toEqual(seen.map((_, i) => i + 1));
    const answer = seen.find(({ frame }) => frame.event?.type === 'message.completed');
    expect(answer?.frame.event?.text).toContain(input);
    log('turn', { events: seen.map(({ frame }) => frame.event?.type).join(' ') });
  }
  const runtimePid = () => run('cut -d" " -f2 /var/lib/yoke/runtime');

  it('installs and starts the runtime, which connects and runs a turn', async () => {
    ({ ref } = await create(`${runId}-b:1`));
    const sandbox = await raw(ref);
    toolbox = `${sandbox.toolbox_proxy_url}/${sandbox.id}`;
    const stub = await build({
      entryPoints: [fileURLToPath(new URL('../live/control-plane-stub.ts', import.meta.url))],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      write: false,
      banner: {
        js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
      },
    });
    await upload(`${DIR}/stub.mjs`, stub.outputFiles[0]?.text ?? '');
    await startStub();

    const report = await timed('bootstrap', () => adapter.bootstrap(ctx, ref, boot));
    log('bootstrap-steps', { ...report });
    expect(report.started).toBe(true);
    await expect.poll(async () => (await hellos()).length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect((await hellos())[0]?.frame.token).toBe(token);
    await turn(T1, 'hello from a real machine');
    const all = await frames();
    const first = all.find(({ frame }) => frame.type === 'turn.event');
    log('since-hello', { firstEventMs: (first?.at ?? 0) - (all[0]?.at ?? 0) });
  });

  it('runs it as its own user, with the token in no command line and no readable file', async () => {
    const pid = await runtimePid();
    expect(await run(`ps -o user= -p ${pid}`)).toBe('yoke');
    expect(await run(`tr '\\0' '\\n' < /proc/${pid}/environ | cut -d= -f1 | sort | tr '\\n' ' '`)).toBe(
      'HOME LANG LOGNAME NODE_ENV PATH USER YOKE_CONTROL_PLANE_URL YOKE_RUNTIME_TOKEN YOKE_RUNTIME_VERSION YOKE_WORKDIR',
    );
    // The bracket keeps this command from finding itself.
    const pattern = token.replace('synthetic', '[s]ynthetic');
    expect(await run(`cat /proc/[0-9]*/cmdline | tr '\\0' ' ' | grep -c '${pattern}' || true`)).toBe('0');
    const places = '/opt/yoke /var/lib/yoke /var/log /home/yoke /run';
    expect(await run(`grep -rl '${pattern}' ${places} 2>/dev/null || true`)).toBe('');
  });

  it('leaves a running runtime alone when the bootstrap is repeated', async () => {
    const pid = await runtimePid();
    expect(await adapter.bootstrap(ctx, ref, boot)).toEqual({ started: false, timings: {} });
    expect(await runtimePid()).toBe(pid);
  });

  it('continues the same process after a pause, and reconnects with its resume token', async () => {
    const pid = await runtimePid();
    await timed('pause', () => adapter.pause(ctx, ref));
    await sleep(5_000);
    await timed('resume', () => adapter.resume(ctx, ref, new Date(Date.now() + LIFETIME_MS)));
    expect(await runtimePid()).toBe(pid);
    await run(`kill -0 ${pid}`);
    await turn(T2, 'after the pause');
    log('connections-after-pause', { count: (await hellos()).length });

    const connections = (await hellos()).length;
    await command({ do: 'drop' });
    await expect.poll(async () => (await hellos()).length, { timeout: 30_000 }).toBe(connections + 1);
    expect((await hellos()).at(-1)?.frame.token).toBe(`resume-token-for-connection-${String(connections)}`);
  });

  it('starts the runtime again after a stop and start, which ends every process', async () => {
    const { providerId } = ref;
    const pid = await runtimePid();
    const reach = (state: string) =>
      expect.poll(async () => (await raw(ref)).status, { timeout: 60_000, interval: 1_000 }).toBe(state);
    await client.call('POST', `/sandboxes/${providerId}/stop`);
    await reach('stopped');
    await client.call('POST', `/sandboxes/${providerId}/start`);
    await reach('running');
    await run(`rm -f ${DIR}/*.jsonl`);
    await startStub();
    const report = await timed('bootstrap-again', () => adapter.bootstrap(ctx, ref, boot));
    expect(report.started).toBe(true);
    expect(Object.keys(report.timings)).toEqual(['start']);
    log('restart', { before: pid, after: await runtimePid() });
    await turn(T3, 'after a restart');
  });

  it('replaces the runtime for a new token and installs harness CLIs', async () => {
    const pid = await runtimePid();
    const harnesses = [
      { kind: 'claude-code', version: '2.1.358' },
      { kind: 'codex', version: '0.179.0' },
    ];
    const next = { ...boot, token: `synthetic-${runId}-token-0002` };
    const report = await timed('bootstrap-harnesses', () =>
      adapter.bootstrap(context({ harnesses }), ref, next),
    );
    log('harness-steps', { ...report });
    expect(await runtimePid()).not.toBe(pid);
    await expect.poll(async () => (await hellos()).at(-1)?.frame.token, { timeout: 30_000 }).toBe(next.token);
    const versions = await run(
      `setpriv --reuid=yoke --regid=yoke --init-groups env HOME=/home/yoke ` +
        `PATH="$(tr '\\0' '\\n' < /proc/$(cut -d' ' -f2 /var/lib/yoke/runtime)/environ | sed -n 's/^PATH=//p')" ` +
        `sh -c 'claude --version; codex --version'`,
    );
    expect(versions).toContain('2.1.358');
    expect(versions).toContain('0.179.0');
  });

  it('is destroyed completely', async () => {
    await destroy(ref);
    expect(await adapter.get(ctx, ref)).toBeNull();
  });
});
