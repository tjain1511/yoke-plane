import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import ssh2, { type Server as SshServer } from 'ssh2';

type Tags = Record<string, string>;
export interface FakeInstance {
  id: string;
  state: 'pending' | 'running' | 'stopping' | 'stopped' | 'shutting-down' | 'terminated';
  reason: string | null;
  tags: Tags;
  group: string;
  launchedAt: Date;
  /** The launch request as it was sent. */
  request: Params;
}
interface FakeGroup {
  id: string;
  name: string;
  tags: Tags;
  /** The addresses that may reach port 22. */
  ingress: string[];
}
export interface SshCall {
  command: string;
  /** What came on standard input. */
  input: Buffer;
}
export interface FakeUserData {
  ssh_keys: { ed25519_private: string; ed25519_public: string };
  ssh_authorized_keys: string[];
  write_files: { path: string; content: string }[];
  runcmd: string[];
}
type Xml = string | number | boolean | Xml[] | { [name: string]: Xml };

/**
 * - `lose-answer`: the call takes effect, then the connection breaks.
 * - `hang`: the call takes effect, and no answer comes.
 * - anything else: the error code of an answer without effect.
 */
export type Ec2Fault = string;

export const ACCESS_KEY_ID = 'AKIASYNTHETIC0000001';
export const SECRET_ACCESS_KEY = 'synthetic-aws-secret-access-key-0000001';
export const EGRESS_ADDRESS = '203.0.113.7';
const SERVER_ERRORS = new Set(['InternalError', 'Unavailable', 'InsufficientInstanceCapacity']);

/** The parameters of a call in the EC2 query protocol. */
export class Params {
  readonly #values: URLSearchParams;
  constructor(body: string) {
    this.#values = new URLSearchParams(body);
  }
  get(name: string): string {
    return this.#values.get(name) ?? '';
  }
  /** `Name.1`, `Name.2` and so on, up to the first that is missing. */
  list(name: string): string[] {
    const found: string[] = [];
    while (this.#values.has(`${name}.${String(found.length + 1)}`)) {
      found.push(this.get(`${name}.${String(found.length + 1)}`));
    }
    return found;
  }
  tags(resource: string): Tags {
    const tags: Tags = {};
    for (let spec = 1; this.#values.has(`TagSpecification.${String(spec)}.ResourceType`); spec++) {
      const prefix = `TagSpecification.${String(spec)}`;
      if (this.get(`${prefix}.ResourceType`) === resource) Object.assign(tags, this.pairs(`${prefix}.Tag`));
    }
    return tags;
  }
  pairs(name: string): Tags {
    const pairs: Tags = {};
    for (let i = 1; this.#values.has(`${name}.${String(i)}.Key`); i++) {
      pairs[this.get(`${name}.${String(i)}.Key`)] = this.get(`${name}.${String(i)}.Value`);
    }
    return pairs;
  }
  /** Whether something with these tags and properties passes every filter. */
  matches(tags: Tags, properties: Tags = {}): boolean {
    for (let i = 1; this.#values.has(`Filter.${String(i)}.Name`); i++) {
      const name = this.get(`Filter.${String(i)}.Name`);
      const wanted = this.list(`Filter.${String(i)}.Value`);
      if (name === 'tag-key') {
        if (!wanted.some((key) => key in tags)) return false;
        continue;
      }
      const actual = name.startsWith('tag:') ? tags[name.slice(4)] : properties[name];
      if (actual === undefined || !wanted.includes(actual)) return false;
    }
    return true;
  }
  toString(): string {
    return this.#values.toString();
  }
}

/** The parts of the EC2 API that the adapter uses, and the SSH server of the machines. */
export class FakeEc2 {
  readonly instances = new Map<string, FakeInstance>();
  readonly groups = new Map<string, FakeGroup>();
  readonly volumes = new Map<string, { tags: Tags; instance: string; status: string }>();
  /** Those that no instance has. */
  readonly interfaces = new Map<string, { tags: Tags; group: string; status: string }>();
  readonly calls: { action: string; params: Params; authorization: string }[] = [];
  readonly sshCalls: SshCall[] = [];
  readonly url: string;
  transitionMs = 5;
  /** How often a security group is still said to be in use after its instance has terminated. */
  groupRefusals = 0;
  pageSize = 1000;
  /** What the next descriptions of instances show instead of how they are, one for each. */
  readonly nextViews: { state?: FakeInstance['state']; hasAddress?: boolean }[] = [];
  /** State that new instances end up in, and why. */
  startsAs: { state: 'running' | 'terminated'; reason: string | null } = { state: 'running', reason: null };
  allowedTypes = ['t3.small', 't4g.small'];
  onExec: (call: SshCall) => { exitCode: number; stdout?: string; stderr?: string } = () => ({ exitCode: 0 });
  /** Makes the machines show this host key instead of their own. */
  hostKey: string | undefined;
  /** Refuses logins, as before cloud-init is done. */
  refuseLogins = 0;
  sshPort = 0;
  readonly #server: Server;
  readonly #tokens = new Map<string, { id: string; body: string }>();
  readonly #faults: { action: string; fault: Ec2Fault }[] = [];
  #ssh: SshServer | undefined;
  #made = 0;

  private constructor(server: Server) {
    this.#server = server;
    this.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    server.on('request', (request: IncomingMessage, response: ServerResponse) => {
      void this.#handle(request, response);
    });
  }

  static async start(): Promise<FakeEc2> {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return new FakeEc2(server);
  }

  /** The next call of this action fails this way. Faults for the same action queue up. */
  failNext(action: string, fault: Ec2Fault): void {
    this.#faults.push({ action, fault });
  }
  count(action: string): number {
    return this.calls.filter((call) => call.action === action).length;
  }
  userDataOf(instance: FakeInstance): FakeUserData {
    const text = Buffer.from(instance.request.get('UserData'), 'base64').toString();
    return JSON.parse(text.replace(/^#cloud-config\n/, '')) as FakeUserData;
  }

  /** An instance that somebody else made. */
  addForeign(tags: Tags = {}): FakeInstance {
    return this.#launch(new Params(''), tags, {}, 'sg-foreign');
  }

  async close(): Promise<void> {
    this.#ssh?.close();
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  #id(kind: string): string {
    return `${kind}-${String(++this.#made).padStart(17, '0')}`;
  }

  #become(instance: FakeInstance, through: FakeInstance['state'], state: FakeInstance['state']): void {
    instance.state = through;
    setTimeout(() => {
      // Something else happened meanwhile.
      if (instance.state !== through) return;
      instance.state = state;
      if (state !== 'terminated') return;
      for (const [id, volume] of this.volumes) if (volume.instance === instance.id) this.volumes.delete(id);
      instance.group = '';
    }, this.transitionMs).unref();
  }

  #launch(request: Params, tags: Tags, volumeTags: Tags, group: string): FakeInstance {
    const id = this.#id('i');
    const { state, reason } = this.startsAs;
    const instance: FakeInstance = {
      id,
      state: 'pending',
      reason,
      tags,
      group,
      launchedAt: new Date(),
      request,
    };
    this.instances.set(id, instance);
    this.volumes.set(this.#id('vol'), { tags: volumeTags, instance: id, status: 'in-use' });
    this.#become(instance, 'pending', state);
    return instance;
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const params = new Params(Buffer.concat(chunks).toString());
    const action = params.get('Action');
    const authorization = request.headers.authorization ?? '';
    this.calls.push({ action, params, authorization });

    const at = this.#faults.findIndex((entry) => entry.action === action);
    const fault = at < 0 ? undefined : this.#faults.splice(at, 1)[0]?.fault;
    const send = (status: number, body: string) => {
      response.writeHead(status, { 'content-type': 'text/xml' });
      response.end(body);
    };
    try {
      if (fault !== undefined && fault !== 'lose-answer' && fault !== 'hang')
        throw new Refusal(fault, 'an injected fault');
      if (!authorization.includes(`Credential=${ACCESS_KEY_ID}/`)) {
        throw new Refusal('AuthFailure', `not able to validate the credentials: ${authorization}`, 401);
      }
      const answer = await this.#act(action, params);
      if (fault === 'lose-answer') request.socket.destroy();
      else if (fault !== 'hang')
        send(200, `<${action}Response>${xml({ requestId: 'r', ...answer })}</${action}Response>`);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      const { code, message, status } = error;
      const Errors = { Error: { Code: code, Message: message } };
      send(status, `<Response>${xml({ Errors, RequestID: 'r' })}</Response>`);
    }
  }

  async #act(action: string, params: Params): Promise<Record<string, Xml>> {
    switch (action) {
      case 'DescribeVpcs':
        return { vpcSet: [{ vpcId: 'vpc-default' }] };
      case 'DescribeSubnets':
        return { subnetSet: [{ subnetId: params.get('SubnetId.1'), vpcId: 'vpc-other' }] };
      case 'DescribeInstanceTypes': {
        const type = params.get('InstanceType.1');
        if (!/^t[34]g?\./.test(type))
          throw new Refusal('InvalidInstanceType', `The type '${type}' does not exist`);
        return {
          instanceTypeSet: [
            {
              instanceType: type,
              vCpuInfo: { defaultVCpus: 2 },
              memoryInfo: { sizeInMiB: type.endsWith('small') ? 2048 : 4096 },
              processorInfo: { supportedArchitectures: [type.startsWith('t4g') ? 'arm64' : 'x86_64'] },
            },
          ],
        };
      }
      case 'DescribeImages': {
        const own = params.get('ImageId.1');
        const arch = params.get('Filter.1.Value.1').includes('arm64') ? 'arm64' : 'amd64';
        const image = (imageId: string, creationDate: string) => ({
          imageId,
          creationDate,
          rootDeviceName: '/dev/sda1',
        });
        if (own) return { imagesSet: [image(own, '2026-01-01T00:00:00.000Z')] };
        return {
          imagesSet: [
            image(`ami-old-${arch}`, '2026-11-01T00:00:00.000Z'),
            image(`ami-new-${arch}`, '2026-12-01T00:00:00.000Z'),
            image(`ami-mid-${arch}`, '2026-11-15T00:00:00.000Z'),
          ],
        };
      }
      case 'RunInstances':
        return this.#run(params);
      case 'DescribeInstances': {
        const found = [...this.instances.values()].filter(({ id, state, tags }) =>
          params.matches(tags, { 'instance-id': id, 'instance-state-name': state }),
        );
        const from = Number(params.get('NextToken') || 0);
        const to = from + this.pageSize;
        const { hasAddress, ...shown } = this.nextViews.shift() ?? {};
        const instancesSet = found
          .slice(from, to)
          .map((instance) => this.#view({ ...instance, ...shown }, hasAddress));
        return {
          reservationSet: instancesSet.map((instance) => ({ instancesSet: [instance] })),
          ...(to < found.length && { nextToken: String(to) }),
        };
      }
      case 'StopInstances':
      case 'StartInstances':
      case 'TerminateInstances': {
        const instance = this.instances.get(params.get('InstanceId.1'));
        if (!instance) throw new Refusal('InvalidInstanceID.NotFound', 'no such instance');
        if (action === 'TerminateInstances') {
          if (instance.state !== 'terminated') this.#become(instance, 'shutting-down', 'terminated');
        } else if (action === 'StopInstances') {
          if (instance.state !== 'running') throw new Refusal('IncorrectInstanceState', 'it is not running');
          this.#become(instance, 'stopping', 'stopped');
        } else {
          if (instance.state !== 'stopped') throw new Refusal('IncorrectInstanceState', 'it is not stopped');
          this.#become(instance, 'pending', 'running');
        }
        return {};
      }
      case 'CreateTags': {
        const instance = this.instances.get(params.get('ResourceId.1'));
        Object.assign(instance?.tags ?? {}, params.pairs('Tag'));
        return {};
      }
      case 'CreateSecurityGroup': {
        const name = params.get('GroupName');
        if ([...this.groups.values()].some((group) => group.name === name)) {
          throw new Refusal('InvalidGroup.Duplicate', 'the group already exists');
        }
        const id = this.#id('sg');
        this.groups.set(id, { id, name, tags: params.tags('security-group'), ingress: [] });
        return { groupId: id };
      }
      case 'DescribeSecurityGroups':
        return {
          securityGroupInfo: [...this.groups.values()]
            .filter(({ id, name, tags }) =>
              params.matches(tags, {
                'group-id': id,
                'group-name': name,
                'vpc-id': params.toString().includes('vpc-other') ? 'vpc-other' : 'vpc-default',
              }),
            )
            .map(({ id, name, tags, ingress }) => ({
              groupId: id,
              groupName: name,
              tagSet: tagSet(tags),
              ipPermissions: ingress.map((cidrIp) => ({
                ipProtocol: 'tcp',
                fromPort: 22,
                toPort: 22,
                ipRanges: [{ cidrIp }],
              })),
            })),
        };
      case 'AuthorizeSecurityGroupIngress':
      case 'RevokeSecurityGroupIngress': {
        const group = this.#group(params);
        const cidr = params.get('IpPermissions.1.IpRanges.1.CidrIp');
        const known = group.ingress.includes(cidr);
        if (action.startsWith('Authorize')) {
          if (known) throw new Refusal('InvalidPermission.Duplicate', 'the rule already exists');
          group.ingress.push(cidr);
        } else {
          if (!known) throw new Refusal('InvalidPermission.NotFound', 'the rule does not exist');
          group.ingress = group.ingress.filter((rule) => rule !== cidr);
        }
        return {};
      }
      case 'DeleteSecurityGroup': {
        const { id } = this.#group(params);
        const users = [...this.instances.values(), ...this.interfaces.values()];
        if (users.some(({ group }) => group === id) || this.groupRefusals-- > 0) {
          throw new Refusal('DependencyViolation', 'the group has a dependent object');
        }
        this.groups.delete(id);
        return {};
      }
      case 'DescribeVolumes':
        return {
          volumeSet: [...this.volumes]
            .filter(([, { tags }]) => params.matches(tags))
            .map(([volumeId, { tags, status }]) => ({ volumeId, status, tagSet: tagSet(tags) })),
        };
      case 'DeleteVolume':
        this.volumes.delete(params.get('VolumeId'));
        return {};
      case 'DescribeNetworkInterfaces':
        return {
          networkInterfaceSet: [...this.interfaces]
            .filter(([, { tags }]) => params.matches(tags))
            .map(([networkInterfaceId, { status }]) => ({ networkInterfaceId, status })),
        };
      case 'DeleteNetworkInterface':
        this.interfaces.delete(params.get('NetworkInterfaceId'));
        return {};
      default:
        throw new Refusal('InvalidAction', `the fake does not know ${action}`);
    }
  }

  #group(params: Params): FakeGroup {
    const group = this.groups.get(params.get('GroupId'));
    if (!group) throw new Refusal('InvalidGroup.NotFound', 'no such group');
    return group;
  }

  async #run(params: Params): Promise<Record<string, Xml>> {
    const type = params.get('InstanceType');
    // As seen on AWS: a dry run does not look at the plan of the account.
    if (params.get('DryRun') === 'true') {
      throw new Refusal('DryRunOperation', 'Request would have succeeded, but DryRun flag is set.', 412);
    }
    if (!this.allowedTypes.includes(type)) {
      throw new Refusal('InvalidParameterCombination', `The type ${type} is not eligible for Free Tier.`);
    }
    const token = params.get('ClientToken');
    const body = params.toString();
    const earlier = this.#tokens.get(token);
    let instance = earlier && this.instances.get(earlier.id);
    if (earlier && earlier.body !== body) {
      throw new Refusal('IdempotentParameterMismatch', 'the token was used with other parameters');
    }
    if (!instance) {
      const group = params.get('NetworkInterface.1.SecurityGroupId.1');
      instance = this.#launch(params, params.tags('instance'), params.tags('volume'), group);
      this.#tokens.set(token, { id: instance.id, body });
      await this.#listen(instance);
    }
    return { instancesSet: [this.#view(instance)] };
  }

  #view({ id, state, tags, launchedAt, reason }: FakeInstance, hasAddress = true): Xml {
    return {
      instanceId: id,
      instanceState: { code: 0, name: state },
      launchTime: launchedAt.toISOString(),
      ...(state === 'running' && hasAddress && { ipAddress: '127.0.0.1' }),
      ...(reason !== null && { stateReason: { code: 'x', message: reason } }),
      tagSet: tagSet(tags),
    };
  }

  /** One server stands for every machine, with the keys of the newest. */
  async #listen(instance: FakeInstance): Promise<void> {
    this.#ssh?.close();
    const { ssh_keys, ssh_authorized_keys } = this.userDataOf(instance);
    const authorized = ssh2.utils.parseKey(ssh_authorized_keys[0] ?? '');
    if (authorized instanceof Error) throw authorized;
    const server = new ssh2.Server({ hostKeys: [this.hostKey ?? ssh_keys.ed25519_private] }, (client) => {
      const allowed = this.groups.get(instance.group)?.ingress.includes(`${EGRESS_ADDRESS}/32`);
      if (!allowed || instance.state !== 'running') {
        client.end();
        return;
      }
      client.on('error', () => undefined);
      client.on('authentication', (login) => {
        const known =
          login.method === 'publickey' &&
          login.username === 'ubuntu' &&
          login.key.data.equals(authorized.getPublicSSH()) &&
          (!login.signature || !login.blob || authorized.verify(login.blob, login.signature));
        if (known && this.refuseLogins === 0) login.accept();
        else {
          if (known) this.refuseLogins--;
          login.reject(['publickey']);
        }
      });
      client.on('session', (accept) => {
        accept().on('exec', (acceptExec, _reject, { command }) => {
          const channel = acceptExec();
          const input: Buffer[] = [];
          channel.on('data', (data: Buffer) => input.push(data));
          channel.on('end', () => {
            const call = { command, input: Buffer.concat(input) };
            this.sshCalls.push(call);
            const { exitCode, stdout = '', stderr = '' } = this.onExec(call);
            channel.write(stdout);
            channel.stderr.write(stderr);
            channel.exit(exitCode);
            channel.end();
          });
        });
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    this.#ssh = server;
    this.sshPort = (server.address() as AddressInfo).port;
  }
}

class Refusal extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = SERVER_ERRORS.has(code) ? 500 : 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const tagSet = (tags: Tags): Xml => Object.entries(tags).map(([key, value]) => ({ key, value }));

function xml(value: Xml): string {
  if (Array.isArray(value)) return value.map((item) => `<item>${xml(item)}</item>`).join('');
  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([name, content]) => `<${name}>${xml(content)}</${name}>`)
      .join('');
  }
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
