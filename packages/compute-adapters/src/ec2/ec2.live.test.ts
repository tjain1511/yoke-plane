// Billable. Run it as described in docs/development/testing.md.
import { createSecretKey, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  AuthorizeSecurityGroupIngressCommand,
  DescribeInstancesCommand,
  DescribeKeyPairsCommand,
  DescribeNetworkInterfacesCommand,
  DescribeSecurityGroupsCommand,
  DescribeVolumesCommand,
  type Instance,
  RevokeSecurityGroupIngressCommand,
  type SecurityGroup,
} from '@aws-sdk/client-ec2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MachineObservation, MachineRef, ProviderContext } from '../adapter.ts';
import { ComputeRejectedError } from '../errors.ts';
import { HARNESSES, HIDDEN, insideMachine, log, timed, TURNS, until } from '../live/in-machine.ts';
import { BACKSTOP_TAG, createEc2Adapter, MACHINE_TAG, PLATFORM_TAG } from './adapter.ts';
import { ec2Client } from './client.ts';
import { machineKeyPair } from './keys.ts';
import { connect, type SshConnection } from './ssh.ts';

const MAX_USD = 0.25;
/**
 * About the list price of a t3.small with 16 GiB of gp3 and a public address. It differs by region.
 * Not verified.
 */
const USD_PER_SECOND = 0.03 / 3600;
const LIFETIME_MS = 60 * 60_000;
const MARGIN_MS = 300_000;

const env = (name: string) => process.env[name] ?? '';
const budget = Number(process.env['YOKE_LIVE_BUDGET_USD']);
const region = env('AWS_REGION');
const credentials = {
  accessKeyId: env('AWS_ACCESS_KEY_ID'),
  secretAccessKey: env('AWS_SECRET_ACCESS_KEY'),
  ...(env('AWS_SESSION_TOKEN') && { sessionToken: env('AWS_SESSION_TOKEN') }),
};
const runId = `live-${Date.now().toString(36)}`;
const secret = createSecretKey(randomBytes(32));
const open = () =>
  createEc2Adapter({
    platformId: runId,
    runtimeBundle: env('YOKE_RUNTIME_BUNDLE') || '/opt/yoke/runtime/main.mjs',
    accessKeys: { currentKeyId: 'live', keys: new Map([['live', secret]]) },
  });
const adapter = open();
const context = (config: Record<string, unknown> = {}, wrong = {}): ProviderContext => ({
  profile: { id: 'live', kind: 'aws-ec2', config: { region, ...config } },
  credentials: { ...credentials, ...wrong },
});
const ctx = context();
const ready = budget >= MAX_USD && region !== '' && credentials.accessKeyId !== '';
const aws = ec2Client({
  region: region || 'none',
  credentials,
  maxAttempts: 8,
  endpoint: undefined,
});

const describeInstances = async (Filters: { Name: string; Values: string[] }[] = []): Promise<Instance[]> => {
  const { Reservations = [] } = await aws.send(new DescribeInstancesCommand({ Filters }));
  return Reservations.flatMap(({ Instances = [] }) => Instances);
};
const platform = { Name: `tag:${PLATFORM_TAG}`, Values: [runId] };
const instanceOf = async ({ providerId }: MachineRef): Promise<Instance> => {
  const [instance] = await describeInstances([platform, { Name: 'instance-id', Values: [providerId] }]);
  if (!instance) throw new Error('the instance is not listed');
  return instance;
};
const groupOf = async ({ machineKey }: MachineRef): Promise<SecurityGroup> => {
  const Filters = [platform, { Name: `tag:${MACHINE_TAG}`, Values: [machineKey] }];
  const [group] = (await aws.send(new DescribeSecurityGroupsCommand({ Filters }))).SecurityGroups ?? [];
  if (!group) throw new Error('the security group is not listed');
  return group;
};
const backstopOf = async (ref: MachineRef) =>
  Number((await instanceOf(ref)).Tags?.find(({ Key }) => Key === BACKSTOP_TAG)?.Value) * 1000;
/** Of everything that this run did not make. Never printed. AWS lists terminated ones for an hour. */
const others = async (): Promise<string[]> =>
  (await describeInstances())
    .filter(({ State }) => State?.Name !== 'terminated')
    .filter(({ Tags = [] }) => !Tags.some(({ Key, Value }) => Key === PLATFORM_TAG && Value === runId))
    .map((i) => `${i.InstanceId ?? ''} ${i.State?.Name ?? ''} ${i.LaunchTime?.toISOString() ?? ''}`)
    .sort();
async function leftovers() {
  const Filters = [platform];
  const instances = (await describeInstances(Filters)).filter(({ State }) => State?.Name !== 'terminated');
  return {
    instances: instances.length,
    volumes: (await aws.send(new DescribeVolumesCommand({ Filters }))).Volumes?.length ?? 0,
    interfaces:
      (await aws.send(new DescribeNetworkInterfacesCommand({ Filters }))).NetworkInterfaces?.length ?? 0,
    groups: (await aws.send(new DescribeSecurityGroupsCommand({ Filters }))).SecurityGroups?.length ?? 0,
    keyPairs: (await aws.send(new DescribeKeyPairsCommand({ Filters }))).KeyPairs?.length ?? 0,
  };
}
const NOTHING = { instances: 0, volumes: 0, interfaces: 0, groups: 0, keyPairs: 0 };
async function list(): Promise<MachineObservation[]> {
  const machines: MachineObservation[] = [];
  for await (const machine of adapter.list(ctx)) machines.push(machine);
  return machines;
}

/** Opens port 22 only until it is connected: a connection outlives the rule that allowed it. */
async function login(ref: MachineRef): Promise<SshConnection> {
  const { PublicIpAddress: host = '' } = await instanceOf(ref);
  const { GroupId } = await groupOf(ref);
  const source = (await (await fetch('https://checkip.amazonaws.com')).text()).trim();
  const IpPermissions = [
    { IpProtocol: 'tcp', FromPort: 22, ToPort: 22, IpRanges: [{ CidrIp: `${source}/32` }] },
  ];
  await aws.send(new AuthorizeSecurityGroupIngressCommand({ GroupId, IpPermissions }));
  try {
    const machine = `${runId}/${ref.machineKey}`;
    return await until('the login', 120_000, () =>
      connect({
        host,
        port: 22,
        username: 'ubuntu',
        loginKey: machineKeyPair(secret, 'login', machine),
        hostKey: machineKeyPair(secret, 'host', machine),
        timeoutMs: 10_000,
      }).catch(() => undefined),
    );
  } finally {
    await aws.send(new RevokeSecurityGroupIngressCommand({ GroupId, IpPermissions }));
  }
}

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

let before: string[] | undefined;
beforeAll(async () => {
  if (!(budget >= MAX_USD)) throw new Error(`needs YOKE_LIVE_BUDGET_USD of at least ${String(MAX_USD)}`);
  if (!ready) throw new Error('needs AWS_REGION and AWS credentials; use scripts/live.sh');
  // AWS refuses requests from a wrong clock, also the ones that would clean up.
  const { headers } = await fetch('https://sts.amazonaws.com', { method: 'HEAD', redirect: 'manual' });
  const skewMs = Date.now() - Date.parse(headers.get('date') ?? '');
  if (!(Math.abs(skewMs) < 60_000)) throw new Error(`the clock is ${String(skewMs)} ms off; sync it first`);
  before = await others();
  log('others-before', { count: before.length });
});
// Also after a failed test. What this misses ends itself at the backstop.
afterAll(async () => {
  if (!before) return;
  for (const { ref } of await list()) await adapter.destroy(ctx, ref);
  const left = await leftovers();
  const after = await others();
  log('sweep', {
    platform: runId,
    left,
    othersUnchanged: JSON.stringify(after) === JSON.stringify(before),
    estimatedUsd: Number(((billedMs / 1000) * USD_PER_SECOND).toFixed(4)),
  });
  expect(left).toEqual(NOTHING);
  expect(after.length).toBe(before.length);
  expect(after.every((entry) => before?.includes(entry))).toBe(true);
});

describe('the adapter on EC2', () => {
  it('validates a profile without provisioning', async () => {
    expect(await timed('validateProfile', () => adapter.validateProfile(ctx))).toEqual({ ok: true });
    const attempts: [ProviderContext, RegExp][] = [
      [context({}, { accessKeyId: 'AKIAAAAAAAAAAAAAAAAA', sessionToken: undefined }), /AuthFailure/],
      [context({}, { secretAccessKey: 'wrong' }), /AuthFailure|SignatureDoesNotMatch/],
      [context({ region: 'eu-west-9' }), /region/],
      [context({ instanceType: 'zz9.large' }), /instance type|InvalidInstanceType/i],
    ];
    for (const [wrong, reason] of attempts) {
      const answer = await adapter.validateProfile(wrong);
      expect(answer).toMatchObject({ ok: false, problems: [expect.stringMatching(reason)] });
      log('invalid', { reason: String(reason) });
    }
    // A dry run does not tell that the free plan of the account excludes a type.
    log('t3.medium', { ...(await adapter.validateProfile(context({ instanceType: 't3.medium' }))) });
    log('capabilities', { ...(await adapter.capabilities(ctx)) });
    expect(await leftovers()).toEqual(NOTHING);
  });

  it('refuses a type above what the account may use, and leaves nothing', async () => {
    const request = { machineKey: `${runId}-big:1`, lifetimeDeadlineAt: new Date(Date.now() + LIFETIME_MS) };
    const attempt = adapter.create(context({ instanceType: 't3.medium' }), request);
    const error: unknown = await attempt.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ComputeRejectedError);
    log('refused', { message: (error as Error).message.slice(0, 160) });
    expect(await leftovers()).toEqual(NOTHING);
  });

  it('creates once per key, stops, starts with the backstop in place, and ends itself', async () => {
    const machineKey = `${runId}-a:1`;
    const lifetimeDeadlineAt = new Date(Date.now() + LIFETIME_MS);
    const [{ ref }, atOnce] = await Promise.all([
      create(machineKey, lifetimeDeadlineAt),
      open().create(ctx, { machineKey, lifetimeDeadlineAt }),
    ]);
    expect(atOnce).toEqual(ref);
    expect((await create(machineKey, lifetimeDeadlineAt)).ref).toEqual(ref);
    expect(await describeInstances([platform])).toHaveLength(1);

    expect(await adapter.get(ctx, ref)).toMatchObject({ ref, state: 'running' });
    expect((await list()).map(({ ref: { machineKey: key } }) => key)).toEqual([machineKey]);
    const instance = await instanceOf(ref);
    const Filters = [platform];
    const [volume] = (await aws.send(new DescribeVolumesCommand({ Filters }))).Volumes ?? [];
    const shape = {
      keyName: instance.KeyName ?? null,
      metadataTokens: instance.MetadataOptions?.HttpTokens,
      encrypted: volume?.Encrypted,
      deletedWithInstance: volume?.Attachments?.[0]?.DeleteOnTermination,
      ingress: (await groupOf(ref)).IpPermissions?.length,
    };
    log('created', shape);
    expect(shape).toEqual({
      keyName: null,
      metadataTokens: 'required',
      encrypted: true,
      deletedWithInstance: true,
      ingress: 0,
    });

    const firesAt = new Date(Math.ceil(lifetimeDeadlineAt.getTime() / 1000) * 1000 + MARGIN_MS);
    expect(await backstopOf(ref)).toBe(firesAt.getTime());
    await timed('pause', () => adapter.pause(ctx, ref));
    expect((await adapter.get(ctx, ref))?.state).toBe('paused');
    await adapter.pause(ctx, ref);
    expect(await timed('resume', () => adapter.resume(ctx, ref, lifetimeDeadlineAt))).toEqual({ firesAt });
    expect((await adapter.get(ctx, ref))?.state).toBe('running');

    // The deadline is a few minutes ago, so that the margin of five minutes ends in about a minute.
    const past = new Date(Date.now() + 75_000 - MARGIN_MS);
    const armed = await timed('rearm', () => adapter.rearmBackstop(ctx, ref, past));
    expect((await groupOf(ref)).IpPermissions).toEqual([]);
    const connection = await login(ref);
    const { run } = insideMachine(() => Promise.resolve(connection.shell));
    log('timer', {
      file: await run('cat /etc/yoke/backstop'),
      state: await run('systemctl is-active yoke-backstop.timer'),
    });
    connection.close();
    await until('the end of the machine', 300_000, async () =>
      (await adapter.get(ctx, ref)) === null ? true : undefined,
    );
    billedMs += Date.now() - (born.get(ref.providerId) ?? Date.now());
    const { State, StateTransitionReason, StateReason } = await instanceOf(ref);
    log('ended-itself', {
      afterMs: Date.now() - (armed.firesAt?.getTime() ?? 0),
      state: State?.Name,
      reason: StateReason?.Code,
      transition: StateTransitionReason?.replace(/\(.*/, ''),
    });

    // Only its group is left, which the reconciler finds and removes.
    const [left, ...more] = await list();
    expect(more).toEqual([]);
    expect(left).toMatchObject({ ref: { machineKey }, state: 'stopped' });
    if (left) await timed('destroy-remains', () => adapter.destroy(ctx, left.ref));
    expect(await list()).toEqual([]);
    await adapter.destroy(ctx, ref);
    expect(await leftovers()).toEqual(NOTHING);
  });
});

describe('a runtime on EC2, with its control plane in the same instance', () => {
  const token = `synthetic-${runId}-token-0001`;
  let ref: MachineRef;
  let deadline: Date;
  let connection: SshConnection | undefined;
  const machine = insideMachine(async () => (connection ??= await login(ref)).shell);
  const boot = { controlPlaneUrl: machine.controlPlaneUrl, token, runtimeVersion: 'live-test' };
  afterAll(() => connection?.close());

  it('installs and starts the runtime, which connects and runs a turn', async () => {
    const since = Date.now();
    ({ ref, lifetimeDeadlineAt: deadline } = await create(`${runId}-b:1`));
    // Prepares the stub first. So the time until the machine lets anyone in is in this step.
    await timed('first-login-and-stub', () => machine.uploadStub());
    await machine.startStub();
    const report = await timed('bootstrap', () => adapter.bootstrap(ctx, ref, boot));
    log('bootstrap-steps', { ...report });
    expect(report.started).toBe(true);
    expect((await groupOf(ref)).IpPermissions).toEqual([]);
    expect((await machine.firstHello()).frame.token).toBe(token);
    log('create-to-hello', { ms: Date.now() - since });
    const { seqs, answer } = await machine.turn(TURNS[0], 'hello from a real machine');
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    expect(answer).toContain('hello from a real machine');
  });

  it('runs it as its own user, with the token in no command line and no file', async () => {
    expect(await machine.exposure(token)).toEqual(HIDDEN);
    // What everything in the machine can read from the metadata service.
    const readable = await machine.run(
      `t=$(curl -sX PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60')\n` +
        `curl -s -H "X-aws-ec2-metadata-token: $t" http://169.254.169.254/latest/user-data`,
    );
    expect(readable).toContain('yoke-backstop');
    expect(readable).not.toContain(token);
  });

  it('leaves a running runtime alone when the bootstrap is repeated', async () => {
    const pid = await machine.runtimePid();
    expect(await timed('bootstrap-noop', () => adapter.bootstrap(ctx, ref, boot))).toEqual({
      started: false,
      timings: {},
    });
    expect(await machine.runtimePid()).toBe(pid);
  });

  it('starts the runtime again after a stop and start', async () => {
    const pid = await machine.runtimePid();
    connection?.close();
    connection = undefined;
    await timed('pause', () => adapter.pause(ctx, ref));
    await sleep(5_000);
    await timed('resume', () => adapter.resume(ctx, ref, deadline));
    await machine.startStub();
    const report = await timed('bootstrap-again', () => adapter.bootstrap(ctx, ref, boot));
    expect(report.started).toBe(true);
    expect(Object.keys(report.timings)).toEqual(['access', 'start']);
    log('restart', { steps: report.timings, before: pid, after: await machine.runtimePid() });
    expect((await machine.firstHello()).frame.token).toBe(token);
    expect((await machine.turn(TURNS[1], 'after a restart')).answer).toContain('after a restart');
    log('backstop-after-restart', {
      timer: await machine.run('systemctl is-active yoke-backstop.timer'),
      file: await machine.run('cat /etc/yoke/backstop'),
    });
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
  });

  it('is destroyed completely', async () => {
    connection?.close();
    connection = undefined;
    await destroy(ref);
    expect(await adapter.get(ctx, ref)).toBeNull();
    expect(await leftovers()).toEqual(NOTHING);
  });
});
