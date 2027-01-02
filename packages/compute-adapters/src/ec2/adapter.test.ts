import { execFileSync } from 'node:child_process';
import { createSecretKey, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AwsEc2ProviderConfig } from '@yoke/contracts';
import ssh2 from 'ssh2';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComputeAdapter, MachineObservation, ProviderContext } from '../adapter.ts';
import {
  ComputeNotAllowedError,
  ComputeRejectedError,
  ComputeTimeoutError,
  MachineNotFoundError,
  MachineNotRunningError,
} from '../errors.ts';
import { getComputeAdapter } from '../registry.ts';
import { createEc2Adapter, type Ec2AdapterOptions } from './adapter.ts';
import { Ec2Config } from './config.ts';
import { ACCESS_KEY_ID, EGRESS_ADDRESS, FakeEc2, SECRET_ACCESS_KEY } from './fake-server.ts';
import { machineKeyPair } from './keys.ts';

const KEY = '0193f3a0-0000-7000-8000-00000000aaaa:1';
const TOKEN = 'synthetic-runtime-token-0001';
const DEADLINE = new Date('2026-12-30T00:00:00Z');
/** The deadline plus the margin of five minutes. */
const FIRES_AT = new Date('2026-12-30T00:05:00Z');
const first = createSecretKey(Buffer.alloc(32, 1));
const second = createSecretKey(Buffer.alloc(32, 2));

let ec2: FakeEc2;
let adapter: ComputeAdapter;
let directory: string;

const context = (
  config: Record<string, unknown> = {},
  secretAccessKey = SECRET_ACCESS_KEY,
  id = ACCESS_KEY_ID,
) =>
  ({
    profile: { id: 'p1', kind: 'aws-ec2', config: { region: 'eu-west-1', ...config } },
    credentials: { accessKeyId: id, secretAccessKey },
  }) satisfies ProviderContext;
const open = (platformId = 'test', options: Partial<Ec2AdapterOptions> = {}) =>
  createEc2Adapter({
    platformId,
    runtimeBundle: join(directory, 'main.mjs'),
    accessKeys: { currentKeyId: 'k1', keys: new Map([['k1', first]]) },
    network: {
      endpoint: ec2.url,
      get sshPort() {
        return ec2.sshPort;
      },
      egressAddress: () => Promise.resolve(EGRESS_ADDRESS),
    },
    ...options,
    timing: {
      maxAttempts: 4,
      callTimeoutMs: 300,
      pollMs: 2,
      transitionMs: 1_000,
      searchLagMs: 200,
      connectMs: 500,
      accessMs: 1_000,
      ...options.timing,
    },
  });
const create = (ctx: ProviderContext = context(), machineKey = KEY) =>
  adapter.create(ctx, { machineKey, lifetimeDeadlineAt: DEADLINE });
const only = () => {
  const [instance, ...others] = [...ec2.instances.values()];
  if (!instance || others.length > 0) throw new Error('expected exactly one instance');
  return instance;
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
const changes = () =>
  ec2.calls.map(({ action }) => action).filter((action) => !action.startsWith('Describe'));

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'yoke-ec2-'));
  await writeFile(join(directory, 'main.mjs'), 'synthetic runtime');
  ec2 = await FakeEc2.start();
  adapter = open();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await ec2.close();
  await rm(directory, { recursive: true, force: true });
});

describe('create', () => {
  it('launches a tagged instance that nothing can reach and that ends itself', async () => {
    const ref = await create();
    expect(ref).toEqual({ machineKey: KEY, providerId: only().id });
    const { request, tags, state } = only();
    expect(state).toBe('running');
    expect(tags).toMatchObject({ 'yoke-machine': KEY, 'yoke-platform': 'test', 'yoke-access': 'k1' });
    expect(request.tags('volume')).toMatchObject({ 'yoke-machine': KEY, 'yoke-platform': 'test' });
    expect(request.tags('network-interface')).toMatchObject({ 'yoke-machine': KEY });
    const sent = Object.fromEntries(new URLSearchParams(request.toString()));
    expect(sent).toMatchObject({
      ImageId: 'ami-new-amd64',
      InstanceType: 't3.small',
      InstanceInitiatedShutdownBehavior: 'terminate',
      'MetadataOptions.HttpTokens': 'required',
      'BlockDeviceMapping.1.Ebs.Encrypted': 'true',
      'BlockDeviceMapping.1.Ebs.DeleteOnTermination': 'true',
      'BlockDeviceMapping.1.Ebs.VolumeSize': '16',
    });
    expect(Object.keys(sent)).not.toContain('KeyName');
    const [group] = [...ec2.groups.values()];
    expect(group).toMatchObject({ ingress: [], tags: { 'yoke-machine': KEY, 'yoke-platform': 'test' } });
    expect(sent['NetworkInterface.1.SecurityGroupId.1']).toBe(group?.id);

    const { write_files: files, runcmd } = ec2.userDataOf(only());
    const deadline = files.find(({ path }) => path === '/etc/yoke/backstop')?.content.trim();
    expect(new Date(Number(deadline) * 1000)).toEqual(FIRES_AT);
    expect(runcmd.join()).toContain('enable --now yoke-backstop.timer');
    const script = files.find(({ path }) => path.endsWith('sbin/yoke-backstop'))?.content ?? '';
    execFileSync('sh', ['-n'], { input: script });
  });

  it('uses the settings of the profile', async () => {
    const config = { instanceType: 't4g.small', subnetId: 'subnet-0123456789abcdef0', volumeGib: 30 };
    await create(context(config));
    const { request } = only();
    expect(request.get('ImageId')).toBe('ami-new-arm64');
    expect(request.get('NetworkInterface.1.SubnetId')).toBe(config.subnetId);
    expect(request.get('BlockDeviceMapping.1.Ebs.VolumeSize')).toBe('30');
    expect(ec2.calls.find(({ action }) => action === 'CreateSecurityGroup')?.params.get('VpcId')).toBe(
      'vpc-other',
    );
  });

  it.each(['InternalError', 'RequestLimitExceeded', 'lose-answer', 'hang'])(
    'makes one instance when the call meets: %s',
    async (fault) => {
      ec2.failNext('RunInstances', fault);
      ec2.failNext('RunInstances', fault);
      await create();
      expect(only().state).toBe('running');
      const tokens = ec2.calls
        .filter(({ action }) => action === 'RunInstances')
        .map(({ params }) => params.get('ClientToken'));
      expect(tokens).toHaveLength(3);
      expect(new Set(tokens).size).toBe(1);
      expect(tokens[0]).toMatch(/^[0-9a-f]{64}$/);
    },
  );

  it('does not wait for ever for an answer', async () => {
    // Four attempts, as configured above.
    for (let attempt = 0; attempt < 4; attempt++) ec2.failNext('DescribeInstances', 'hang');
    expect(await failure(list())).toBeInstanceOf(ComputeTimeoutError);
  });

  it('returns the same instance to a later attempt, also with other settings', async () => {
    const ref = await create();
    expect(await create(context({ volumeGib: 20 }))).toEqual(ref);
    expect(ec2.count('RunInstances')).toBe(1);
    expect(ec2.groups.size).toBe(1);
  });

  it('makes one instance when two workers do it at once', async () => {
    const refs = await Promise.all([create(), open().create(context({ volumeGib: 20 }), request())]);
    expect(refs[0]).toEqual(refs[1]);
    expect(ec2.instances.size).toBe(1);
    expect(ec2.groups.size).toBe(1);
    function request() {
      return { machineKey: KEY, lifetimeDeadlineAt: DEADLINE };
    }
  });

  it('can be repeated when the outcome is unknown', async () => {
    for (let i = 0; i < 4; i++) ec2.failNext('RunInstances', 'InternalError');
    await expect(create()).rejects.toThrow(ComputeTimeoutError);
    await create();
    expect(ec2.instances.size).toBe(1);
    expect(ec2.groups.size).toBe(1);
  });

  it("reports what EC2 refuses, in EC2's words, and leaves nothing behind", async () => {
    const error = await failure(create(context({ instanceType: 't3.medium' })));
    expect(error).toBeInstanceOf(ComputeRejectedError);
    expect(error.message).toContain('The account at AWS does not allow this machine: ');
    expect(error.message).toContain('not eligible for Free Tier');
    expect(ec2.instances.size).toBe(0);
    expect(ec2.groups.size).toBe(0);
  });

  it('names the quota of processors when that is used up', async () => {
    ec2.failNext('RunInstances', 'VcpuLimitExceeded');
    const error = await failure(create());
    expect(error).toBeInstanceOf(ComputeRejectedError);
    expect(error.message).toContain('The account at AWS does not allow this machine: VcpuLimitExceeded: ');
    expect(ec2.groups.size).toBe(0);
  });

  it('says how large the machine is', async () => {
    const config = context({ volumeGib: 100 });
    expect(await adapter.size(config, await create(config))).toEqual({
      ...{ vcpus: 2, memoryMib: 2048, diskMib: 102_400 },
    });
  });

  it('leaves nothing behind when the instance fails to start', async () => {
    ec2.startsAs = { state: 'terminated', reason: 'Client.VolumeLimitExceeded' };
    await expect(create()).rejects.toThrow(/could not start the instance: Client.VolumeLimitExceeded/);
    expect(ec2.groups.size).toBe(0);
    expect(ec2.volumes.size).toBe(0);
  });
});

describe('get and list', () => {
  it.each([
    ['pending', 'created'],
    ['running', 'running'],
    ['stopping', 'running'],
    ['stopped', 'paused'],
  ] as const)('reads %s as %s', async (state, expected) => {
    const ref = await create();
    only().state = state;
    expect(await adapter.get(context(), ref)).toMatchObject({ ref, state: expected });
    expect((await list()).map((machine) => machine.state)).toEqual([expected]);
  });

  it.each(['shutting-down', 'terminated'] as const)('reads %s as gone', async (state) => {
    const ref = await create();
    only().state = state;
    expect(await adapter.get(context(), ref)).toBeNull();
  });

  it('lists every page of this platform and nothing else', async () => {
    ec2.pageSize = 2;
    const keys = Array.from({ length: 5 }, (_, i) => `s:${String(i + 1)}`);
    for (const key of keys) await create(context(), key);
    await open('other').create(context(), { machineKey: 'other:1', lifetimeDeadlineAt: DEADLINE });
    ec2.addForeign();
    ec2.addForeign({ 'yoke-machine': 's:9' });
    expect((await list()).map(({ ref }) => ref.machineKey).sort()).toEqual(keys);
    expect((await list(open('other'))).map(({ ref }) => ref.machineKey)).toEqual(['other:1']);
  });

  it('finds what is left of a machine that ended itself, to be removed', async () => {
    const ref = await create();
    only().state = 'terminated';
    only().group = '';
    const [left, ...others] = await list();
    expect(others).toEqual([]);
    expect(left).toMatchObject({ ref: { machineKey: ref.machineKey }, state: 'stopped' });
    if (!left) return;
    ec2.volumes.clear();
    await adapter.destroy(context(), left.ref);
    expect(await adapter.get(context(), left.ref)).toBeNull();
    expect(await list()).toEqual([]);
    expect(ec2.groups.size).toBe(0);
  });
});

describe('an instance that is not ours', () => {
  it('is never seen or touched', async () => {
    const foreign = ec2.addForeign({ Name: 'precious', 'yoke-platform': 'another' });
    await expect.poll(() => foreign.state).toBe('running');
    const ref = { machineKey: KEY, providerId: foreign.id };
    expect(await adapter.get(context(), ref)).toBeNull();
    await adapter.destroy(context(), ref);
    await expect(adapter.pause(context(), ref)).rejects.toThrow(MachineNotFoundError);
    await expect(adapter.resume(context(), ref, DEADLINE)).rejects.toThrow(MachineNotFoundError);
    await expect(adapter.rearmBackstop(context(), ref, DEADLINE)).rejects.toThrow(MachineNotFoundError);
    const boot = { controlPlaneUrl: 'http://x', token: TOKEN, runtimeVersion: '1' };
    await expect(adapter.bootstrap(context(), ref, boot)).rejects.toThrow(MachineNotFoundError);
    expect(changes()).toEqual([]);
    expect(foreign.state).toBe('running');
  });
});

describe('pause and resume', () => {
  it('stops and starts, can be repeated, and keeps the backstop', async () => {
    const ref = await create();
    await adapter.pause(context(), ref);
    expect(only().state).toBe('stopped');
    await adapter.pause(context(), ref);
    expect(ec2.count('StopInstances')).toBe(1);
    // The time is on the disk of the machine, so nothing has to be changed in it.
    expect(await adapter.resume(context(), ref, DEADLINE)).toEqual({ firesAt: FIRES_AT });
    expect(only().state).toBe('running');
    expect(await adapter.resume(context(), ref, DEADLINE)).toEqual({ firesAt: FIRES_AT });
    expect(ec2.count('StartInstances')).toBe(1);
    expect(ec2.sshCalls).toEqual([]);
  });

  it('resumes one that is still stopping', async () => {
    const ref = await create();
    ec2.transitionMs = 100;
    const pausing = adapter.pause(context(), ref);
    await expect.poll(() => only().state, { interval: 5 }).toBe('stopping');
    await Promise.allSettled([adapter.resume(context(), ref, DEADLINE), pausing]);
    expect(only().state).toBe('running');
  });

  it('writes another deadline into the machine', async () => {
    const ref = await create();
    const later = new Date(DEADLINE.getTime() + 3_600_000);
    const firesAt = new Date(FIRES_AT.getTime() + 3_600_000);
    expect(await adapter.rearmBackstop(context(), ref, later)).toEqual({ firesAt });
    expect(ec2.sshCalls).toHaveLength(1);
    expect(ec2.sshCalls[0]?.input.toString()).toContain(`export AT='${String(firesAt.getTime() / 1000)}'`);
    expect(only().tags['yoke-backstop']).toBe(String(firesAt.getTime() / 1000));
    expect([...ec2.groups.values()][0]?.ingress).toEqual([]);
    expect(await adapter.rearmBackstop(context(), ref, later)).toEqual({ firesAt });
    expect(ec2.sshCalls).toHaveLength(1);
  });

  it('tells a machine that is gone from one that has not started', async () => {
    const ref = await create();
    only().state = 'pending';
    await expect(adapter.pause(context(), ref)).rejects.toThrow(MachineNotRunningError);
    only().state = 'terminated';
    await expect(adapter.pause(context(), ref)).rejects.toThrow(MachineNotFoundError);
    await expect(adapter.resume(context(), ref, DEADLINE)).rejects.toThrow(MachineNotFoundError);
  });
});

describe('destroy', () => {
  it('returns once instance, volume and group are gone, more than once', async () => {
    const ref = await create();
    ec2.groupRefusals = 2;
    ec2.failNext('TerminateInstances', 'InternalError');
    await adapter.destroy(context(), ref);
    expect(only().state).toBe('terminated');
    expect(ec2.groups.size).toBe(0);
    expect(ec2.volumes.size).toBe(0);
    expect(ec2.count('DeleteSecurityGroup')).toBeGreaterThan(2);
    await adapter.destroy(context(), ref);
    await adapter.destroy(context(), { ...ref, providerId: 'i-none' });
    expect(ec2.count('TerminateInstances')).toBe(2);
  });

  it('removes a volume that outlived its instance', async () => {
    const ref = await create();
    const [volume] = [...ec2.volumes.values()];
    if (volume) Object.assign(volume, { instance: 'detached', status: 'available' });
    await adapter.destroy(context(), ref);
    expect(ec2.volumes.size).toBe(0);
  });

  it('removes a network interface that no instance has', async () => {
    const ref = await create();
    const { group, tags } = only();
    ec2.interfaces.set('eni-1', { tags, group, status: 'available' });
    ec2.interfaces.set('eni-2', {
      tags: { ...tags, 'yoke-platform': 'other' },
      group: '',
      status: 'available',
    });
    await adapter.destroy(context(), ref);
    expect([...ec2.interfaces.keys()]).toEqual(['eni-2']);
    expect(ec2.groups.size).toBe(0);
  });

  it('does not claim success while something is still there', async () => {
    const ref = await create();
    ec2.groupRefusals = Infinity;
    adapter = open('test', { timing: { transitionMs: 50 } });
    await expect(adapter.destroy(context(), ref)).rejects.toThrow(/still there/);
    ec2.transitionMs = 60_000;
    only().state = 'running';
    await expect(adapter.destroy(context(), ref)).rejects.toThrow(/not terminated yet/);
  });
});

describe('calls to EC2', () => {
  it('acts for the profile, whatever the environment of this process says', async () => {
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'AKIAOFTHEWORKER00000');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'other');
    vi.stubEnv('AWS_REGION', 'us-east-1');
    await open().validateProfile(context());
    for (const { authorization } of ec2.calls) {
      expect(authorization).toContain(`Credential=${ACCESS_KEY_ID}/`);
      expect(authorization).toContain('/eu-west-1/ec2/');
    }
  });

  it('never shows a credential, even if EC2 repeats it', async () => {
    const wrong = 'AKIASYNTHETICWRONG02';
    const answer = await adapter.validateProfile(context({}, SECRET_ACCESS_KEY, wrong));
    expect(answer).toEqual({ ok: false, problems: [expect.stringContaining('AuthFailure')] });
    expect(JSON.stringify(answer)).not.toContain(wrong);
  });

  it('needs a platform ID and access keys', async () => {
    expect(() => getComputeAdapter('aws-ec2')).toThrow(ComputeNotAllowedError);
    expect(() => getComputeAdapter('aws-ec2', { ec2: {} })).toThrow(ComputeNotAllowedError);
    adapter = createEc2Adapter({ platformId: 'test' });
    await expect(create()).rejects.toThrow(/no access keys/);
  });
});

describe('validateProfile and capabilities', () => {
  it('asks for a dry run and creates nothing', async () => {
    expect(await adapter.validateProfile(context())).toEqual({ ok: true });
    expect(changes()).toEqual(['RunInstances']);
    expect(ec2.calls.at(-1)?.params.get('DryRun')).toBe('true');
    expect(ec2.instances.size).toBe(0);
  });

  it('says what is wrong', async () => {
    const problems = async (config: Record<string, unknown>) => adapter.validateProfile(context(config));
    expect(await problems({ instanceType: 'zz9.plural' })).toMatchObject({
      problems: [expect.stringContaining('InvalidInstanceType')],
    });
    const nothing: ProviderContext = {
      ...context({ region: 'mars', volumeGib: 1, typo: 1 }),
      credentials: {},
    };
    expect(await adapter.validateProfile(nothing)).toEqual({
      ok: false,
      problems: [
        expect.stringContaining('region'),
        expect.stringContaining('volumeGib'),
        expect.stringContaining('typo'),
        expect.stringContaining('access key'),
      ],
    });
  });

  it('describes machines as large as their type, without a lifetime limit', async () => {
    const harnesses = [{ kind: 'codex', version: '1.2.3' }];
    expect(await adapter.capabilities(context({ instanceType: 't3.medium', harnesses }))).toEqual({
      isolation: 'vm',
      pause: 'disk',
      maxLifetimeSeconds: null,
      egressPolicy: false,
      nestedContainers: true,
      privateNetworks: true,
      desktop: true,
      idempotency: 'key',
      maxCpu: 2,
      maxMemoryMib: 4096,
      harnesses: ['codex'],
    });
    ec2.failNext('DescribeInstanceTypes', 'UnauthorizedOperation');
    const imageId = 'ami-0123456789abcdef0';
    expect(await open().capabilities(context({ imageId }))).toMatchObject({
      maxMemoryMib: 2048,
      harnesses: null,
    });
  });

  it('has the settings that the API accepts', () => {
    const full = {
      region: 'eu-west-1',
      instanceType: 't4g.small',
      imageId: 'ami-0123456789abcdef0',
      subnetId: 'subnet-0123456789abcdef0',
      volumeGib: 20,
      desktop: 'always',
      harnesses: [{ kind: 'codex', version: '1.2.3' }],
    };
    expect(Object.keys(AwsEc2ProviderConfig.shape).sort()).toEqual(Object.keys(full).sort());
    expect(Ec2Config.parse(AwsEc2ProviderConfig.parse(full))).toMatchObject(full);
    for (const wrong of [
      { region: 'x.evil.example/' },
      { instanceType: 'big' },
      { volumeGib: 7 },
      { node: {} },
    ]) {
      expect(AwsEc2ProviderConfig.safeParse({ ...full, ...wrong }).success).toBe(false);
    }
  });
});

describe('bootstrap', () => {
  const boot = { controlPlaneUrl: 'https://plane.example.test', token: TOKEN, runtimeVersion: '1' };
  const inputs = () => ec2.sshCalls.map(({ input }) => input.toString());
  const answer = (first: string) => {
    ec2.onExec = ({ command, input }) => {
      if (command.includes('cat >')) return { exitCode: 0 };
      const text = input.toString();
      if (text.includes('export TOKEN=')) return { exitCode: 0, stdout: 'timing start 1100\nstarted\n' };
      return { exitCode: 0, stdout: text.includes('export TOKEN_HASH=') ? `${first}\n` : '' };
    };
  };
  const ingress = () => [...ec2.groups.values()].map((group) => group.ingress);

  it('opens port 22 to this address only while it works, and keeps the token off command lines', async () => {
    const ref = await create();
    answer('missing');
    const during: string[][][] = [];
    const respond = ec2.onExec;
    ec2.onExec = (call) => {
      during.push(structuredClone(ingress()));
      return respond(call);
    };
    expect(await adapter.bootstrap(context(), ref, boot)).toEqual({
      started: true,
      timings: { access: expect.any(Number) as unknown, upload: expect.any(Number) as unknown, start: 1100 },
    });
    expect(during).toEqual(during.map(() => [[`${EGRESS_ADDRESS}/32`]]));
    expect(ingress()).toEqual([[]]);

    const [timer, , upload, start] = ec2.sshCalls;
    expect(timer?.input.toString()).toContain('yoke-backstop.timer');
    expect(upload?.input.toString()).toBe('synthetic runtime');
    expect(start?.input.toString()).toContain(`export TOKEN='${TOKEN}'`);
    for (const { command } of ec2.sshCalls) expect(command).not.toContain(TOKEN);
    expect(only().request.toString()).not.toContain(TOKEN);
    expect(JSON.stringify(ec2.calls.map(({ params }) => params.toString()))).not.toContain(TOKEN);
    for (const input of [timer, start]) execFileSync('sh', ['-n'], { input: input?.input });
  });

  it('changes nothing when the runtime with this token runs', async () => {
    const ref = await create();
    answer('running');
    expect(await adapter.bootstrap(context(), ref, boot)).toEqual({ started: false, timings: {} });
    expect(inputs().join()).not.toContain('export TOKEN=');
    expect(ingress()).toEqual([[]]);
  });

  it('starts an installed runtime again after a stop and start, without uploading it', async () => {
    const ref = await create();
    answer('installed');
    await adapter.pause(context(), ref);
    await expect(adapter.bootstrap(context(), ref, boot)).rejects.toThrow(MachineNotRunningError);
    await adapter.resume(context(), ref, DEADLINE);
    // Another worker: nothing about the machine is in memory.
    const report = await open().bootstrap(context(), ref, boot);
    expect(Object.keys(report.timings)).toEqual(['access', 'start']);
  });

  it('waits for an instance that ran a moment ago, and says what was missing', async () => {
    const ref = await create();
    answer('running');
    ec2.nextViews.push({ state: 'pending' }, { hasAddress: false }, { hasAddress: false });
    expect(await adapter.bootstrap(context(), ref, boot)).toEqual({
      started: false,
      timings: { ready: expect.any(Number) as unknown },
      waitedFor: ['EC2 says that it is pending', 'EC2 does not name its public address'],
    });
    adapter = open('test', { timing: { readyMs: 20 } });
    ec2.nextViews.push(...Array.from({ length: 1_000 }, () => ({ hasAddress: false })));
    // Another attempt would not help when the subnet gives no addresses.
    await expect(adapter.bootstrap(context(), ref, boot)).rejects.toThrow(ComputeRejectedError);
  });

  it('waits until the machine lets it in, and removes rules that were left open', async () => {
    const ref = await create();
    answer('running');
    ec2.refuseLogins = 2;
    [...ec2.groups.values()][0]?.ingress.push('198.51.100.1/32');
    await adapter.bootstrap(context(), ref, boot);
    expect(ec2.refuseLogins).toBe(0);
    expect(ingress()).toEqual([[]]);
  });

  it('sends nothing to a machine with another host key, and closes the port', async () => {
    ec2.hostKey = machineKeyPair(second, 'host', 'someone else').privateKey;
    const ref = await create();
    adapter = open('test', { timing: { accessMs: 50 } });
    const error = await failure(adapter.bootstrap(context(), ref, boot));
    expect(error).toBeInstanceOf(ComputeTimeoutError);
    expect(error.message).toContain('another host key');
    expect(ec2.sshCalls).toEqual([]);
    expect(ingress()).toEqual([[]]);
  });

  it('reports why it failed, without the token, and closes the port', async () => {
    const ref = await create();
    ec2.onExec = ({ input }) =>
      input.toString().includes('export TOKEN=')
        ? { exitCode: 1, stderr: `bad token ${TOKEN}\nthe runtime ended at once\n` }
        : { exitCode: 0, stdout: 'installed\n' };
    const error = await failure(adapter.bootstrap(context(), ref, boot));
    expect(error.message).toContain('the runtime ended at once');
    expect(error.message).not.toContain(TOKEN);
    expect(ingress()).toEqual([[]]);
  });

  it('opens a machine with the key it was made with, as long as that is known', async () => {
    const ref = await create();
    answer('running');
    const rotated = new Map([
      ['k2', second],
      ['k1', first],
    ]);
    await open('test', { accessKeys: { currentKeyId: 'k2', keys: rotated } }).bootstrap(context(), ref, boot);
    rotated.delete('k1');
    const without = open('test', { accessKeys: { currentKeyId: 'k2', keys: rotated } });
    await expect(without.bootstrap(context(), ref, boot)).rejects.toThrow(/key "k1" .* not configured/);
  });
});

describe('the keys of a machine', () => {
  it('are valid for OpenSSH, and differ by secret, purpose and machine', () => {
    const secret = createSecretKey(randomBytes(32));
    const key = machineKeyPair(secret, 'login', 'a');
    expect(machineKeyPair(secret, 'login', 'a')).toEqual(key);
    const parsed = ssh2.utils.parseKey(key.privateKey);
    if (parsed instanceof Error) throw parsed;
    expect(parsed.type).toBe('ssh-ed25519');
    expect(`ssh-ed25519 ${parsed.getPublicSSH().toString('base64')} yoke`).toBe(key.publicKey);
    const signature = parsed.sign('data');
    expect(parsed.verify('data', signature)).toBe(true);
    const others = [
      machineKeyPair(secret, 'host', 'a'),
      machineKeyPair(secret, 'login', 'b'),
      machineKeyPair(first, 'login', 'a'),
    ];
    expect(new Set([key, ...others].map(({ publicKey }) => publicKey)).size).toBe(4);
  });
});
