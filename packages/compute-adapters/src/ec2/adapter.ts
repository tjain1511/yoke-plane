import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  type _InstanceType,
  AuthorizeSecurityGroupIngressCommand,
  CreateSecurityGroupCommand,
  CreateTagsCommand,
  DeleteNetworkInterfaceCommand,
  DeleteSecurityGroupCommand,
  DeleteVolumeCommand,
  DescribeImagesCommand,
  DescribeInstancesCommand,
  DescribeInstanceTypesCommand,
  DescribeNetworkInterfacesCommand,
  DescribeSecurityGroupsCommand,
  DescribeSubnetsCommand,
  DescribeVolumesCommand,
  DescribeVpcsCommand,
  type EC2Client,
  type Filter,
  type Instance,
  type InstanceStateName,
  type IpPermission,
  type ResourceType,
  RevokeSecurityGroupIngressCommand,
  RunInstancesCommand,
  type RunInstancesCommandInput,
  type SecurityGroup,
  StartInstancesCommand,
  StopInstancesCommand,
  type Tag,
  TerminateInstancesCommand,
} from '@aws-sdk/client-ec2';
import { providerBackstopSeconds } from '@yoke/domain';
import type {
  Backstop,
  ComputeAdapter,
  ComputeCapabilities,
  MachineObservation,
  MachineRef,
  ObservedMachineState,
  ProviderContext,
} from '../adapter.ts';
import { execute, installRuntime, runtimeBundleLoader } from '../bootstrap.ts';
import { type Look, type Ready, whenReady, withWait } from '../ready.ts';
import {
  ComputeNotAllowedError,
  beyondLimit,
  ComputeRejectedError,
  ComputeTimeoutError,
  MachineNotFoundError,
  MachineNotRunningError,
} from '../errors.ts';
import { codeOf, ec2Client, mapError } from './client.ts';
import { Ec2Config, Ec2Credentials } from './config.ts';
import { type MachineAccessKeys, machineKeyPair, type SshKey } from './keys.ts';
import { connect, type SshConnection, SshRefusedError } from './ssh.ts';
import { joinPrivateNetworks } from '../private-networks.ts';
import { BACKSTOP_FILE, START_BACKSTOP, userData } from './user-data.ts';

export interface Ec2AdapterOptions {
  /**
   * Marks this installation's resources. Two installations that share an AWS account and this value
   * would destroy each other's machines as orphans, so there is no default.
   */
  platformId: string;
  /** The self-contained runtime, built by `pnpm --filter @yoke/runtime build`. For `bootstrap`. */
  runtimeBundle?: string;
  /** For `create` and `bootstrap`. */
  accessKeys?: MachineAccessKeys;
  now?: () => Date;
  /** For tests. */
  timing?: Partial<Ec2Timing>;
  /** For tests. */
  network?: Partial<Ec2Network>;
}

export interface Ec2Timing {
  maxAttempts: number;
  /** For one attempt of one call. */
  callTimeoutMs: number;
  /** Between two looks at something that is changing. */
  pollMs: number;
  /** How long to wait for a machine to reach a state before the caller has to try again. */
  transitionMs: number;
  /**
   * How long a machine that was seen running may lack what a bootstrap needs. The controller repeats the
   * bootstrap a few times, and all of that has to fit into the time for a boot.
   */
  readyMs: number;
  /** How long a new resource may be missing from descriptions. */
  searchLagMs: number;
  /** For one attempt to log in. */
  connectMs: number;
  /** How long a new machine may take to let the worker in. */
  accessMs: number;
  cacheMs: number;
}

export interface Ec2Network {
  /** Replaces the address of AWS. */
  endpoint: string;
  sshPort: number;
  /** The address that connections of this process come from, as machines see it. */
  egressAddress: () => Promise<string>;
}

const TIMING: Ec2Timing = {
  maxAttempts: 8,
  callTimeoutMs: 30_000,
  pollMs: 3_000,
  // Stopping takes about half a minute, but AWS does not promise it.
  transitionMs: 240_000,
  readyMs: 30_000,
  searchLagMs: 30_000,
  connectMs: 10_000,
  accessMs: 150_000,
  cacheMs: 600_000,
};

export const MACHINE_TAG = 'yoke-machine';
export const PLATFORM_TAG = 'yoke-platform';
/** When the machine ends itself, in seconds since 1970. What the machine follows is a file in it. */
export const BACKSTOP_TAG = 'yoke-backstop';
/** Which of the access keys opens the machine. */
const ACCESS_TAG = 'yoke-access';
const CREATED_TAG = 'yoke-created';

/** Canonical's account and its images of the current LTS release. */
const UBUNTU_OWNER = '099720109477';
const ubuntu = (architecture: string) =>
  `ubuntu/images/hvm-ssd-gp3/ubuntu-resolute-26.04-${architecture}-server-*`;
/** The default user of those images. */
const LOGIN = 'ubuntu';

/** Of `t3.small`. Used when AWS does not say what the configured type has. */
const DEFAULT_SIZE = { cpu: 2, memoryMib: 2048 };

const LIVE: InstanceStateName[] = ['pending', 'running', 'stopping', 'stopped'];

/** Null once nothing is left to use or to pay for. */
function observedState(state: InstanceStateName | undefined): ObservedMachineState | null {
  switch (state) {
    case 'pending':
      return 'created';
    case 'stopped':
      return 'paused';
    case 'shutting-down':
    case 'terminated':
      return null;
    default:
      return 'running';
  }
}

/** The quota of processors, that of instances, and a type that the plan of the account leaves out. */
const BEYOND_LIMIT = /: ((?:VcpuLimitExceeded|InstanceLimitExceeded): .*|.*not eligible for Free Tier.*)$/s;

interface InstanceTypeInfo {
  architecture: 'amd64' | 'arm64';
  cpu: number;
  memoryMib: number;
}

interface Session {
  aws: EC2Client;
  config: Ec2Config;
  credentials: Ec2Credentials;
  /** Tells accounts and regions apart in caches. */
  scope: string;
}

interface Refused {
  refused: string;
}
const isRefused = (answer: object): answer is Refused => 'refused' in answer;

/** Runs a call and translates its errors, except those with a code in `expect`. */
async function attempt<T>(
  { credentials }: Session,
  what: string,
  call: () => Promise<T>,
  expect: readonly string[],
): Promise<T | Refused> {
  try {
    return await call();
  } catch (error) {
    const code = codeOf(error);
    if (code !== undefined && expect.includes(code)) return { refused: code };
    throw mapError(error, what, credentials);
  }
}
const call = <T>(session: Session, what: string, run: () => Promise<T>): Promise<T> =>
  attempt(session, what, run, []) as Promise<T>;

const tagOf = ({ Tags }: { Tags?: Tag[] | undefined }, name: string): string | undefined =>
  Tags?.find(({ Key }) => Key === name)?.Value;
const filter = (Name: string, ...Values: string[]): Filter => ({ Name, Values });

/**
 * Machines on EC2 instances. They keep their disk while paused, but no process.
 *
 * It only ever acts on resources that carry the tags of this platform. EC2 ends no machine by itself,
 * so each machine has a timer that shuts it down, which terminates it. The timer does not run while a
 * machine is stopped: only the platform removes a stopped one.
 */
export function createEc2Adapter(options: Ec2AdapterOptions): ComputeAdapter {
  const { platformId, accessKeys, network = {} } = options;
  const timing = { ...TIMING, ...options.timing };
  const now = options.now ?? (() => new Date());
  const egressAddress = network.egressAddress ?? askForEgressAddress;
  const loadBundle = runtimeBundleLoader(options.runtimeBundle);
  const typeCache = new Map<string, { info: InstanceTypeInfo; until: number }>();

  /** The problems never repeat a value, because one may have been put in the wrong field. */
  const parse = (ctx: ProviderContext): Session | { problems: string[] } => {
    const config = Ec2Config.safeParse(ctx.profile.config);
    const credentials = Ec2Credentials.safeParse(ctx.credentials);
    const problems = (config.error?.issues ?? []).map(
      ({ path, message }) => `${path.join('.') || 'configuration'}: ${message}`,
    );
    if (!credentials.success) problems.push('no access key is configured for this provider profile');
    if (!config.success || !credentials.success) return { problems };
    const { region } = config.data;
    const { maxAttempts, callTimeoutMs } = timing;
    const { endpoint } = network;
    return {
      aws: ec2Client({ region, credentials: credentials.data, maxAttempts, callTimeoutMs, endpoint }),
      config: config.data,
      credentials: credentials.data,
      scope: `${region} ${credentials.data.accessKeyId}`,
    };
  };

  const open = (ctx: ProviderContext): Session => {
    const session = parse(ctx);
    if ('problems' in session) throw new ComputeRejectedError(session.problems.join('; '));
    return session;
  };

  const tags = (machineKey: string, more: Record<string, string> = {}): Tag[] =>
    Object.entries({
      Name: `yoke ${machineKey}`,
      [PLATFORM_TAG]: platformId,
      [MACHINE_TAG]: machineKey,
      ...more,
    }).map(([Key, Value]) => ({ Key, Value }));
  const ours = filter(`tag:${PLATFORM_TAG}`, platformId);
  const ofMachine = (machineKey: string) => [ours, filter(`tag:${MACHINE_TAG}`, machineKey)];

  async function* instances(session: Session, filters: Filter[]): AsyncGenerator<Instance> {
    let NextToken: string | undefined;
    do {
      const command = new DescribeInstancesCommand({ Filters: [ours, ...filters], NextToken });
      const page = await call(session, 'DescribeInstances', () => session.aws.send(command));
      for (const { Instances = [] } of page.Reservations ?? []) yield* Instances;
      NextToken = page.NextToken;
    } while (NextToken);
  }

  /** Null for a machine that is not ours, does not exist or, for a few seconds, is very new. */
  const find = async (session: Session, id: string): Promise<Instance | null> => {
    for await (const instance of instances(session, [filter('instance-id', id)])) return instance;
    return null;
  };
  const findByKey = async (session: Session, machineKey: string): Promise<Instance | null> => {
    const filters = [filter(`tag:${MACHINE_TAG}`, machineKey), filter('instance-state-name', ...LIVE)];
    for await (const instance of instances(session, filters)) return instance;
    return null;
  };

  const groups = async (session: Session, filters: Filter[]): Promise<SecurityGroup[]> => {
    const found: SecurityGroup[] = [];
    let NextToken: string | undefined;
    do {
      const command = new DescribeSecurityGroupsCommand({ Filters: filters, NextToken });
      const page = await call(session, 'DescribeSecurityGroups', () => session.aws.send(command));
      found.push(...(page.SecurityGroups ?? []));
      NextToken = page.NextToken;
    } while (NextToken);
    return found;
  };

  /** Looks until `done` returns something other than undefined. */
  const until = async <T>(
    goal: string | (() => string),
    limitMs: number,
    done: () => Promise<T | undefined>,
  ): Promise<T> => {
    const deadline = performance.now() + limitMs;
    for (;;) {
      const result = await done();
      if (result !== undefined) return result;
      if (performance.now() > deadline) {
        throw new ComputeTimeoutError(typeof goal === 'string' ? goal : goal());
      }
      await sleep(timing.pollMs);
    }
  };

  /** Waits for an instance that is on its way to `target`. */
  const reach = (session: Session, ref: MachineRef, target: 'running' | 'stopped'): Promise<Instance> =>
    until(`${ref.providerId} is not ${target} yet`, timing.transitionMs, async () => {
      const instance = await find(session, ref.providerId);
      if (!instance || observedState(instance.State?.Name) === null) throw new MachineNotFoundError(ref);
      return instance.State?.Name === target ? instance : undefined;
    });

  const typeInfo = async (session: Session): Promise<InstanceTypeInfo> => {
    const { instanceType } = session.config;
    const key = `${session.scope} ${instanceType}`;
    const cached = typeCache.get(key);
    if (cached && cached.until > performance.now()) return cached.info;
    const command = new DescribeInstanceTypesCommand({ InstanceTypes: [instanceType as _InstanceType] });
    const answer = await call(session, 'DescribeInstanceTypes', () => session.aws.send(command));
    const type = answer.InstanceTypes?.[0];
    if (!type) throw new ComputeRejectedError(`instanceType: EC2 has no type "${instanceType}" here`);
    const info: InstanceTypeInfo = {
      architecture: type.ProcessorInfo?.SupportedArchitectures?.includes('arm64') ? 'arm64' : 'amd64',
      cpu: type.VCpuInfo?.DefaultVCpus ?? DEFAULT_SIZE.cpu,
      memoryMib: type.MemoryInfo?.SizeInMiB ?? DEFAULT_SIZE.memoryMib,
    };
    typeCache.set(key, { info, until: performance.now() + timing.cacheMs });
    return info;
  };

  const image = async (session: Session): Promise<{ id: string; rootDevice: string }> => {
    const { imageId } = session.config;
    const command = new DescribeImagesCommand(
      imageId === undefined
        ? {
            Owners: [UBUNTU_OWNER],
            Filters: [
              filter('name', ubuntu((await typeInfo(session)).architecture)),
              filter('state', 'available'),
            ],
          }
        : { ImageIds: [imageId] },
    );
    const answer = await call(session, 'DescribeImages', () => session.aws.send(command));
    const images = answer.Images ?? [];
    const newest = images.sort((a, b) => (b.CreationDate ?? '').localeCompare(a.CreationDate ?? ''))[0];
    if (!newest?.ImageId || !newest.RootDeviceName) {
      throw new ComputeRejectedError(`imageId: EC2 has no ${imageId ?? 'Ubuntu'} image in this region`);
    }
    return { id: newest.ImageId, rootDevice: newest.RootDeviceName };
  };

  const vpcOf = async (session: Session): Promise<string> => {
    const { subnetId } = session.config;
    if (subnetId !== undefined) {
      const command = new DescribeSubnetsCommand({ SubnetIds: [subnetId] });
      const answer = await call(session, 'DescribeSubnets', () => session.aws.send(command));
      const vpc = answer.Subnets?.[0]?.VpcId;
      if (vpc) return vpc;
      throw new ComputeRejectedError('subnetId: EC2 does not have this subnet');
    }
    const command = new DescribeVpcsCommand({ Filters: [filter('is-default', 'true')] });
    const answer = await call(session, 'DescribeVpcs', () => session.aws.send(command));
    const vpc = answer.Vpcs?.[0]?.VpcId;
    if (vpc) return vpc;
    throw new ComputeRejectedError('this region has no default VPC, so the profile needs a subnetId');
  };

  /** Everything about a launch that does not depend on the machine. */
  const launch = async (session: Session): Promise<RunInstancesCommandInput> => {
    const { instanceType, volumeGib } = session.config;
    const { id, rootDevice } = await image(session);
    return {
      ImageId: id,
      InstanceType: instanceType as _InstanceType,
      MinCount: 1,
      MaxCount: 1,
      // What turns the timer in the machine into an end of the costs.
      InstanceInitiatedShutdownBehavior: 'terminate',
      MetadataOptions: { HttpTokens: 'required', HttpEndpoint: 'enabled', HttpPutResponseHopLimit: 1 },
      BlockDeviceMappings: [
        {
          DeviceName: rootDevice,
          Ebs: { VolumeSize: volumeGib, VolumeType: 'gp3', Encrypted: true, DeleteOnTermination: true },
        },
      ],
    };
  };
  const networkInterface = ({ config: { subnetId } }: Session, group?: string) => ({
    DeviceIndex: 0,
    AssociatePublicIpAddress: true,
    DeleteOnTermination: true,
    ...(subnetId !== undefined && { SubnetId: subnetId }),
    ...(group !== undefined && { Groups: [group] }),
  });

  /** The group of one machine. It lets nothing in, except the worker during a bootstrap. */
  const ensureGroup = async (session: Session, machineKey: string): Promise<string> => {
    const vpc = await vpcOf(session);
    const name = `yoke ${platformId} ${machineKey}`;
    const command = new CreateSecurityGroupCommand({
      GroupName: name,
      Description: 'One machine of Yoke Plane. Lets nothing in.',
      VpcId: vpc,
      TagSpecifications: [
        {
          ResourceType: 'security-group',
          Tags: tags(machineKey, { [CREATED_TAG]: now().toISOString() }),
        },
      ],
    });
    const created = await attempt(session, 'CreateSecurityGroup', () => session.aws.send(command), [
      'InvalidGroup.Duplicate',
    ]);
    if (!isRefused(created) && created.GroupId) return created.GroupId;
    // An earlier attempt made it. The tags make sure that it was ours.
    return until('the security group is not listed yet', timing.searchLagMs, async () => {
      const [group] = await groups(session, [
        ...ofMachine(machineKey),
        filter('group-name', name),
        filter('vpc-id', vpc),
      ]);
      return group?.GroupId;
    });
  };

  /** Deletes what a machine leaves behind, and returns once nothing with its tag is left. */
  const removeRemains = async (session: Session, machineKey: string): Promise<void> => {
    const { aws } = session;
    await until(`something of machine ${machineKey} is still there`, timing.transitionMs, async () => {
      const Filters = ofMachine(machineKey);
      const volumes = await call(session, 'DescribeVolumes', () =>
        aws.send(new DescribeVolumesCommand({ Filters })),
      );
      const interfaces = await call(session, 'DescribeNetworkInterfaces', () =>
        aws.send(new DescribeNetworkInterfacesCommand({ Filters })),
      );
      let left = 0;
      for (const { NetworkInterfaceId, Status } of interfaces.NetworkInterfaces ?? []) {
        left++;
        // It goes with the instance too. But two launches at the same time with one token can leave a
        // second one, which keeps the group in use for some minutes.
        if (Status !== 'available') continue;
        const command = new DeleteNetworkInterfaceCommand({ NetworkInterfaceId });
        await attempt(session, 'DeleteNetworkInterface', () => aws.send(command), [
          'InvalidNetworkInterfaceID.NotFound',
          'InvalidNetworkInterface.InUse',
          'InvalidParameterValue',
        ]);
      }
      for (const { VolumeId, State } of volumes.Volumes ?? []) {
        if (State === 'deleted') continue;
        left++;
        // It goes with the instance. One that is free now did not.
        if (State !== 'available') continue;
        await attempt(session, 'DeleteVolume', () => aws.send(new DeleteVolumeCommand({ VolumeId })), [
          'InvalidVolume.NotFound',
          'VolumeInUse',
        ]);
      }
      for (const { GroupId } of await groups(session, Filters)) {
        // It stays in use for a minute or more after its instance is gone.
        const deleted = await attempt(
          session,
          'DeleteSecurityGroup',
          () => aws.send(new DeleteSecurityGroupCommand({ GroupId })),
          ['DependencyViolation', 'InvalidGroup.InUse', 'InvalidGroup.NotFound'],
        );
        if (!isRefused(deleted) || deleted.refused === 'InvalidGroup.NotFound') continue;
        left++;
      }
      return left === 0 ? true : undefined;
    });
  };

  /** Follows from the deadline alone, so that a repeated request is the same request. */
  const backstopAt = (lifetimeDeadlineAt: Date): number =>
    Math.ceil(lifetimeDeadlineAt.getTime() / 1000) +
    providerBackstopSeconds(
      { createdAt: lifetimeDeadlineAt, maxLifetimeSeconds: 0 },
      lifetimeDeadlineAt,
      null,
    );

  const keysOf = (instance: Instance): { login: SshKey; host: SshKey } => {
    const keyId = tagOf(instance, ACCESS_TAG) ?? '';
    const secret = accessKeys?.keys.get(keyId);
    if (!secret)
      throw new ComputeNotAllowedError(`the key "${keyId}" that opens this machine is not configured`);
    const machine = `${platformId}/${tagOf(instance, MACHINE_TAG) ?? ''}`;
    return { login: machineKeyPair(secret, 'login', machine), host: machineKeyPair(secret, 'host', machine) };
  };

  /** Removes `opened`, which may not be listed yet, and every other rule that lets something in. */
  const closeGroup = async (session: Session, groupId: string, opened: IpPermission): Promise<void> => {
    let rules = [opened];
    await until(`${groupId} still lets something in`, timing.searchLagMs, async () => {
      const command = new RevokeSecurityGroupIngressCommand({ GroupId: groupId, IpPermissions: rules });
      await attempt(session, 'RevokeSecurityGroupIngress', () => session.aws.send(command), [
        'InvalidPermission.NotFound',
        'InvalidGroup.NotFound',
      ]);
      const [group] = await groups(session, [ours, filter('group-id', groupId)]);
      rules = group?.IpPermissions ?? [];
      return rules.length === 0 ? true : undefined;
    });
  };

  /**
   * Lets this process, and nobody else, reach port 22 of the machine for as long as `use` takes. Port 22
   * is closed again when it ends, also after a failure; if that fails, so does this, to be repeated.
   */
  const withAccess = async <T>(
    session: Session,
    ref: MachineRef,
    instance: Instance,
    use: (connection: SshConnection) => Promise<T>,
  ): Promise<T> => {
    const { login, host } = keysOf(instance);
    const { PublicIpAddress: address } = instance;
    const [group] = await groups(session, ofMachine(tagOf(instance, MACHINE_TAG) ?? ''));
    if (!address || !group?.GroupId) throw unreachable(ref);
    const groupId = group.GroupId;
    const source = await egressAddress();
    const rule: IpPermission = {
      IpProtocol: 'tcp',
      FromPort: 22,
      ToPort: 22,
      IpRanges: [{ CidrIp: `${source}/32`, Description: 'Yoke Plane worker, during a bootstrap only' }],
    };
    const allow = new AuthorizeSecurityGroupIngressCommand({ GroupId: groupId, IpPermissions: [rule] });
    let connection: SshConnection | undefined;
    try {
      let reason = '';
      const problem = () => `cannot log in to machine ${ref.machineKey}: ${reason}`;
      connection = await until(problem, timing.accessMs, async () => {
        // Every time, because another worker that has finished with this machine closes the port.
        await attempt(session, 'AuthorizeSecurityGroupIngress', () => session.aws.send(allow), [
          'InvalidPermission.Duplicate',
        ]);
        try {
          return await connect({
            host: address,
            port: network.sshPort ?? 22,
            username: LOGIN,
            loginKey: login,
            hostKey: host,
            timeoutMs: timing.connectMs,
          });
        } catch (error) {
          // Refusals are normal until cloud-init has written the keys.
          reason = error instanceof SshRefusedError ? error.message : `no answer on port 22 from ${source}`;
          return undefined;
        }
      });
      return await use(connection);
    } finally {
      connection?.close();
      await closeGroup(session, groupId, rule);
    }
  };

  /** A machine that `withAccess` can log in to. Its address may be known only after it runs. */
  const reachable = (session: Session, ref: MachineRef): Promise<Ready<Instance>> =>
    whenReady(
      ref,
      async (): Promise<Look<Instance>> => {
        const instance = await find(session, ref.providerId);
        const state = instance?.State?.Name;
        if (!instance || observedState(state) === null) throw new MachineNotFoundError(ref);
        if (state === 'stopping' || state === 'stopped') throw new MachineNotRunningError(ref, state);
        if (state !== 'running') return { missing: `EC2 says that it is ${state ?? 'in no state'}` };
        if (instance.PublicIpAddress) return { ready: instance };
        // More often the subnet gives none, which no other attempt changes.
        return { missing: 'EC2 does not name its public address', otherwise: unreachable(ref) };
      },
      timing,
    );

  const rearm = async (
    session: Session,
    ref: MachineRef,
    instance: Instance,
    lifetimeDeadlineAt: Date,
  ): Promise<Backstop> => {
    const wanted = backstopAt(lifetimeDeadlineAt);
    // The timer keeps an absolute time on the disk, which neither a stop nor a start changes.
    if (Number(tagOf(instance, BACKSTOP_TAG)) !== wanted) {
      if (instance.State?.Name !== 'running') throw new MachineNotRunningError(ref);
      const command = `set -eu; echo "$AT" > ${BACKSTOP_FILE}.new; mv ${BACKSTOP_FILE}.new ${BACKSTOP_FILE}; ${START_BACKSTOP}`;
      await withAccess(session, ref, instance, ({ shell }) =>
        execute(shell, { command, env: { AT: String(wanted) } }, 30_000),
      );
      const tag = new CreateTagsCommand({
        Resources: [ref.providerId],
        Tags: [{ Key: BACKSTOP_TAG, Value: String(wanted) }],
      });
      await call(session, 'CreateTags', () => session.aws.send(tag));
    }
    return { firesAt: new Date(wanted * 1000) };
  };

  return {
    kind: 'aws-ec2',

    async capabilities(ctx): Promise<ComputeCapabilities> {
      const session = parse(ctx);
      const known = 'problems' in session ? undefined : session;
      // Credentials that may not read this are not a reason to stop.
      const size = known && (await typeInfo(known).catch(() => undefined));
      return {
        isolation: 'vm',
        pause: 'disk',
        maxLifetimeSeconds: null,
        egressPolicy: false,
        nestedContainers: true,
        privateNetworks: true,
        desktop: true,
        idempotency: 'key',
        // A machine is as large as its type.
        maxCpu: size?.cpu ?? DEFAULT_SIZE.cpu,
        maxMemoryMib: size?.memoryMib ?? DEFAULT_SIZE.memoryMib,
        // An image of one's own may contain some already.
        harnesses:
          known && known.config.imageId === undefined ? known.config.harnesses.map(({ kind }) => kind) : null,
      };
    },

    async validateProfile(ctx) {
      const session = parse(ctx);
      if ('problems' in session) return { ok: false, problems: session.problems };
      try {
        await vpcOf(session);
        const command = new RunInstancesCommand({
          ...(await launch(session)),
          NetworkInterfaces: [networkInterface(session)],
          DryRun: true,
        });
        // EC2 checks the request and the permission. It does not check quotas, nor whether the account may
        // use the type: an account on the free plan learns that from the first launch.
        const answer = await attempt(session, 'RunInstances', () => session.aws.send(command), [
          'DryRunOperation',
        ]);
        if (!isRefused(answer)) throw new Error('EC2 did not treat a dry run as one');
        return { ok: true };
      } catch (error) {
        if (error instanceof ComputeRejectedError) return { ok: false, problems: [error.message] };
        if (!(error instanceof ComputeTimeoutError) || !error.message.includes('ENOTFOUND')) throw error;
        return { ok: false, problems: [`region: AWS has no region "${session.config.region}"`] };
      }
    },

    async create(ctx, { machineKey, lifetimeDeadlineAt }) {
      const session = open(ctx);
      const { aws } = session;
      const secret = accessKeys?.keys.get(accessKeys.currentKeyId);
      if (!accessKeys || !secret)
        throw new ComputeNotAllowedError('no access keys for machines are configured');

      let instance = await findByKey(session, machineKey);
      if (!instance) {
        const base = await launch(session);
        const group = await ensureGroup(session, machineKey);
        const machine = `${platformId}/${machineKey}`;
        const backstop = backstopAt(lifetimeDeadlineAt);
        const marks = tags(machineKey);
        const mark = (ResourceType: ResourceType, Tags = marks) => ({ ResourceType, Tags });
        const command = new RunInstancesCommand({
          ...base,
          // The same for every attempt, so that a repeated request returns the same instance.
          ClientToken: createHash('sha256').update(machine).digest('hex'),
          NetworkInterfaces: [networkInterface(session, group)],
          UserData: Buffer.from(
            userData({
              hostKey: machineKeyPair(secret, 'host', machine),
              loginKey: machineKeyPair(secret, 'login', machine).publicKey,
              backstopAt: backstop,
            }),
          ).toString('base64'),
          TagSpecifications: [
            mark(
              'instance',
              tags(machineKey, {
                [BACKSTOP_TAG]: String(backstop),
                [ACCESS_TAG]: accessKeys.currentKeyId,
              }),
            ),
            mark('volume'),
            mark('network-interface'),
          ],
        });
        let answer;
        try {
          // The token was used with other arguments: a setting or the image has changed since.
          answer = await attempt(session, 'RunInstances', () => aws.send(command), [
            'IdempotentParameterMismatch',
          ]);
        } catch (error) {
          // Nothing was launched, so nothing may stay.
          if (!(error instanceof ComputeRejectedError)) throw error;
          await removeRemains(session, machineKey);
          const [, said] = BEYOND_LIMIT.exec(error.message) ?? [];
          throw said === undefined ? error : beyondLimit('AWS', said);
        }
        instance = isRefused(answer)
          ? await until(`EC2 does not list machine ${machineKey} yet`, timing.searchLagMs, async () => {
              return (await findByKey(session, machineKey)) ?? undefined;
            })
          : (answer.Instances?.[0] ?? null);
      }
      const id = instance?.InstanceId;
      if (id === undefined) throw new ComputeTimeoutError(`EC2 did not name the instance of ${machineKey}`);
      const ref: MachineRef = { machineKey, providerId: id };

      const visibleBy = performance.now() + timing.searchLagMs;
      const failure = await until(`${id} does not run yet`, timing.transitionMs, async () => {
        const current = await find(session, id);
        if (!current) return performance.now() > visibleBy ? 'it disappeared while it started' : undefined;
        if (observedState(current.State?.Name) === null) {
          return current.StateReason?.Message ?? 'it was terminated while it started';
        }
        return current.State?.Name === 'pending' ? undefined : '';
      });
      if (failure !== '') {
        await removeRemains(session, machineKey);
        throw new ComputeRejectedError(`EC2 could not start the instance: ${failure}`);
      }
      return ref;
    },

    async get(ctx, ref) {
      const instance = await find(open(ctx), ref.providerId);
      return instance && observe(instance, ref.machineKey);
    },

    async size(ctx) {
      const session = open(ctx);
      const { cpu, memoryMib } = await typeInfo(session);
      return { vcpus: cpu, memoryMib, diskMib: session.config.volumeGib * 1024 };
    },

    /** Also what is left of a machine that ended itself, so that it gets removed. */
    async *list(ctx) {
      const session = open(ctx);
      const remains = await groups(session, [ours, filter('tag-key', MACHINE_TAG)]);
      const seen = new Set<string>();
      for await (const instance of instances(session, [filter('instance-state-name', ...LIVE)])) {
        const machineKey = tagOf(instance, MACHINE_TAG);
        const observation = machineKey === undefined ? null : observe(instance, machineKey);
        if (!observation) continue;
        seen.add(observation.ref.machineKey);
        yield observation;
      }
      for (const group of remains) {
        const machineKey = tagOf(group, MACHINE_TAG) ?? '';
        if (seen.has(machineKey) || !group.GroupId) continue;
        yield {
          ref: { machineKey, providerId: group.GroupId },
          state: 'stopped',
          createdAt: new Date(tagOf(group, CREATED_TAG) ?? 0),
        };
      }
    },

    async pause(ctx, ref) {
      const session = open(ctx);
      const state = (await find(session, ref.providerId))?.State?.Name;
      if (state === undefined || observedState(state) === null) throw new MachineNotFoundError(ref);
      if (state === 'pending') throw new MachineNotRunningError(ref);
      if (state === 'running') {
        const command = new StopInstancesCommand({ InstanceIds: [ref.providerId] });
        // It changed meanwhile, which the wait below finds out.
        await attempt(session, 'StopInstances', () => session.aws.send(command), ['IncorrectInstanceState']);
      }
      await reach(session, ref, 'stopped');
    },

    async resume(ctx, ref, lifetimeDeadlineAt) {
      const session = open(ctx);
      let state = (await find(session, ref.providerId))?.State?.Name;
      if (state === 'stopping') state = (await reach(session, ref, 'stopped')).State?.Name;
      if (state === 'stopped') {
        const command = new StartInstancesCommand({ InstanceIds: [ref.providerId] });
        await attempt(session, 'StartInstances', () => session.aws.send(command), ['IncorrectInstanceState']);
      }
      return rearm(session, ref, await reach(session, ref, 'running'), lifetimeDeadlineAt);
    },

    async destroy(ctx, ref) {
      const session = open(ctx);
      // Looks for the tags, so an instance that is not ours is never touched.
      const instance = await find(session, ref.providerId);
      if (instance) {
        if (observedState(instance.State?.Name) !== null) {
          const command = new TerminateInstancesCommand({ InstanceIds: [ref.providerId] });
          await attempt(session, 'TerminateInstances', () => session.aws.send(command), [
            'InvalidInstanceID.NotFound',
          ]);
        }
        await until(`${ref.providerId} is not terminated yet`, timing.transitionMs, async () => {
          const state = (await find(session, ref.providerId))?.State?.Name;
          return state === undefined || state === 'terminated' ? true : undefined;
        });
      }
      const machineKey = (instance && tagOf(instance, MACHINE_TAG)) ?? ref.machineKey;
      if (machineKey !== '') await removeRemains(session, machineKey);
    },

    async rearmBackstop(ctx, ref, lifetimeDeadlineAt) {
      const session = open(ctx);
      const instance = await find(session, ref.providerId);
      if (!instance || observedState(instance.State?.Name) === null) throw new MachineNotFoundError(ref);
      return rearm(session, ref, instance, lifetimeDeadlineAt);
    },

    async bootstrap(ctx, ref, boot) {
      const session = open(ctx);
      const bundle = await loadBundle();
      const instance = await reachable(session, ref);
      const since = performance.now();
      return withAccess(session, ref, instance.value, async ({ shell }) => {
        const access = Math.round(performance.now() - since);
        await execute(shell, { command: START_BACKSTOP, env: {} }, 30_000);
        const report = await installRuntime(shell, bundle, session.config, boot);
        return withWait(
          report.started ? { ...report, timings: { access, ...report.timings } } : report,
          instance,
        );
      });
    },

    async joinNetworks(ctx, ref, networks) {
      const session = open(ctx);
      const { value: instance } = await reachable(session, ref);
      return withAccess(session, ref, instance, ({ shell }) => joinPrivateNetworks(shell, networks));
    },
  };
}

function observe(instance: Instance, machineKey: string): MachineObservation | null {
  const state = observedState(instance.State?.Name);
  return (
    state && {
      ref: { machineKey, providerId: instance.InstanceId ?? '' },
      state,
      createdAt: instance.LaunchTime ?? new Date(),
    }
  );
}

const unreachable = (ref: MachineRef) =>
  new ComputeRejectedError(`machine ${ref.machineKey} has no public address or security group`);

/** Asks a service of Amazon, because the worker may be behind any number of address translations. */
async function askForEgressAddress(): Promise<string> {
  try {
    const answer = await fetch('https://checkip.amazonaws.com', {
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    const address = (await answer.text()).trim();
    if (answer.ok && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(address)) return address;
  } catch {
    // Reported below.
  }
  throw new ComputeTimeoutError('could not find out the public address of this worker');
}
