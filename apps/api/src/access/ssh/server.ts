import { once } from 'node:events';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { Id, ProcessStart } from '@yoke/contracts';
import {
  addSshConnection,
  createSshGrant,
  findDisabledSshLogin,
  findSshKeyOwners,
  findSshLogin,
  getAccessGrant,
  getMembershipRole,
  getSession,
  type GrantPlace,
  organizationOfSession,
  removeSshConnection,
  SSH_SEEN_EVERY_MS,
  type StoredGrant,
  type TenantContext,
  type TenantScope,
  touchSshConnection,
  touchSshKey,
  withTenant,
} from '@yoke/db';
import type { FastifyBaseLogger } from 'fastify';
import ssh2, { type AuthContext, type Connection, type PublicKeyAuthContext, type ServerChannel } from 'ssh2';
import type { ApiDependencies } from '../../dependencies.ts';
import { appendUserAction } from '../../audit.ts';
import { ApiError } from '../../http/errors.ts';
import { loadSettings } from '../../settings.ts';
import { type AccessHub, endShared } from '../hub.ts';
import { type MachineConnection, MachineConnectionError, type ProcessEnd } from '../machine-connection.ts';
import { allowAccess, auditOpened, NAME_REFUSED } from '../open.ts';
import { sharedStanding } from '../policy.ts';
import { fingerprintOf, type SshAddress } from './address.ts';

const MAX_CONNECTIONS = 500;
/** Of them, those that did not log in yet. One more takes the place of the oldest, which had its time. */
const MAX_WAITING = 100;
/** How long a program may take to close its side after ours. */
const CLOSE_GRACE_MS = 1_000;
/** An editor opens one for each port that it forwards, and for each request to it. */
const MAX_CHANNELS = 64;
/** An SSH program tries all the keys that it has. */
const MAX_ATTEMPTS = 12;
/** Names whose refusal is on record already, in this process. */
const MAX_REFUSED_NAMES = 1_000;
const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::']);
const DEFAULT_SIZE = { cols: 80, rows: 24 };

type Deps = Pick<ApiDependencies, 'db' | 'config' | 'clock' | 'timings'>;

/** Whom a connection belongs to, once somebody logged in. */
interface Login {
  tenant: TenantScope;
  grant: StoredGrant;
}
/** What else can come of a login: a way in that is closed now, for a reason that the person may know. */
type Outcome = Login | { refusal: string };

/**
 * The SSH server of the control plane (ADR 0039). It runs nothing itself: every process, file transfer and
 * port goes over a connection that the runtime of the machine makes, like terminals and pages do.
 */
export class SshFront {
  readonly #deps: Deps;
  readonly #hub: AccessHub;
  readonly #log: FastifyBaseLogger;
  readonly #server: Server;
  readonly #ssh: ssh2.Server;
  /** By address and port of the other side, in the order in which they came. */
  readonly #sockets = new Map<string, { socket: Socket; limit: NodeJS.Timeout; isIn: boolean }>();
  readonly #visits = new Set<Visit>();
  /** Editors try again every few seconds, which is one refusal and not hundreds. */
  readonly #refusedNames = new Set<string>();

  constructor(deps: Deps, hub: AccessHub, { hostKey }: SshAddress, log: FastifyBaseLogger) {
    this.#deps = deps;
    this.#hub = hub;
    this.#log = log;
    // The library tells of a connection only when the other side has said something, and never closes one
    // whose other side stays. So the sockets are kept here.
    this.#server = createServer((socket) => {
      this.#arrive(socket);
    });
    this.#ssh = new ssh2.Server(
      { hostKeys: [hostKey], ident: 'yoke', keepaliveInterval: 30_000, keepaliveCountMax: 3 },
      (client, { ip, port }) => {
        this.#welcome(client, `${ip} ${String(port)}`);
      },
    );
    for (const server of [this.#server, this.#ssh]) {
      server.on('error', (error: Error) => {
        log.error({ err: error }, 'the SSH server failed');
      });
    }
    hub.onChange((id) => {
      for (const visit of this.#visits) visit.changed(id);
    });
  }

  async listen(): Promise<void> {
    const { HOST, YOKE_SSH_PORT } = this.#deps.config;
    this.#server.listen(YOKE_SSH_PORT, HOST);
    await once(this.#server, 'listening');
    const { port } = this.#server.address() as AddressInfo;
    this.#log.info({ port }, 'listening for SSH');
  }

  async close(): Promise<void> {
    const closed = new Promise<void>((resolve) => {
      this.#server.close(() => {
        resolve();
      });
    });
    for (const visit of this.#visits) visit.end();
    for (const { socket, isIn } of this.#sockets.values()) if (!isIn) socket.destroy();
    await Promise.race([
      closed,
      new Promise((resolve) => setTimeout(resolve, this.#deps.timings.shutdownGraceMs).unref()),
    ]);
  }

  #arrive(socket: Socket): void {
    const waiting = [...this.#sockets.values()].filter(({ isIn }) => !isIn);
    if (waiting.length >= MAX_WAITING) waiting[0]?.socket.destroy();
    else if (this.#sockets.size >= MAX_CONNECTIONS) {
      socket.destroy();
      return;
    }
    const key = `${String(socket.remoteAddress)} ${String(socket.remotePort)}`;
    const limit = setTimeout(() => {
      socket.destroy();
    }, this.#deps.timings.sshLoginMs);
    this.#sockets.set(key, { socket, limit, isIn: false });
    socket.once('close', () => {
      clearTimeout(limit);
      this.#sockets.delete(key);
    });
    this.#ssh.injectSocket(socket);
  }

  #welcome(client: Connection, key: string): void {
    // Whoever scans the port breaks off, or speaks something else.
    client.on('error', (error) => {
      this.#log.debug({ err: error }, 'an SSH connection failed');
    });
    const arrived = this.#sockets.get(key);
    if (!arrived) {
      client.end();
      return;
    }
    const { socket, limit } = arrived;
    const loggedIn = () => {
      arrived.isIn = true;
      clearTimeout(limit);
    };
    const visit = new Visit(
      { client, socket, loggedIn, refusedNames: this.#refusedNames },
      this.#deps,
      this.#hub,
      this.#log,
    );
    this.#visits.add(visit);
    client.once('close', () => {
      this.#visits.delete(visit);
      visit.closed();
    });
  }
}

/** Is not there when the program does not want to know. */
type Answer = (() => unknown) | undefined;

/** One connection of an SSH program. */
class Visit {
  readonly #client: Connection;
  readonly #socket: Socket;
  readonly #loggedIn: () => void;
  readonly #refusedNames: Set<string>;
  readonly #deps: Deps;
  readonly #hub: AccessHub;
  #log: FastifyBaseLogger;
  #outcome: Outcome | undefined;
  /** The grant was made for this connection, and ends with it. */
  #isOwnGrant = false;
  #isClosed = false;
  #isEnding = false;
  #attempts = 0;
  #channels = 0;
  #heardAt = performance.now();
  #checking = false;
  #checkAgain = false;
  #timer: NodeJS.Timeout | undefined;
  /** Its ID in the list of open connections, once it is there. */
  #connection: Promise<string | undefined> | undefined;
  #seenAt = performance.now();

  constructor(
    {
      client,
      socket,
      loggedIn,
      refusedNames,
    }: { client: Connection; socket: Socket; loggedIn: () => void; refusedNames: Set<string> },
    deps: Deps,
    hub: AccessHub,
    log: FastifyBaseLogger,
  ) {
    this.#client = client;
    this.#socket = socket;
    this.#loggedIn = loggedIn;
    this.#refusedNames = refusedNames;
    this.#deps = deps;
    this.#hub = hub;
    this.#log = log;
    client.on('authentication', (context) => {
      this.#attempts++;
      if (this.#attempts > MAX_ATTEMPTS) {
        this.end();
        return;
      }
      this.#authenticate(context).catch((error: unknown) => {
        log.error({ err: error }, 'could not check an SSH login');
        context.reject([]);
      });
    });
    client.on('ready', () => {
      this.#ready();
    });
  }

  async #authenticate(context: AuthContext): Promise<void> {
    if (context.method === 'none') {
      const login = await this.#loginByName(context.username);
      if (login) this.#accept(context, login);
      else context.reject(['publickey']);
      return;
    }
    if (context.method !== 'publickey') {
      context.reject(['publickey']);
      return;
    }
    const outcome = await this.#loginByKey(context);
    if (outcome === undefined) context.reject(['publickey']);
    // Only asked whether this key would do. It has proved nothing yet.
    else if (outcome === 'would do') context.accept();
    else this.#accept(context, outcome);
  }

  #accept(context: AuthContext, outcome: Outcome): void {
    this.#outcome = outcome;
    context.accept();
  }

  /** The name is a secret that the product gave out, for one session and until its grant ends. */
  async #loginByName(login: string): Promise<Login | undefined> {
    const { db, clock } = this.#deps;
    if (!/^y-[a-z2-7]{32}$/.test(login)) return undefined;
    const found = await findSshLogin(db, { login, now: clock.now() });
    if (!found) {
      const disabled = await findDisabledSshLogin(db, { login, now: clock.now() });
      if (disabled) await this.#recordRefusedName(disabled);
      return undefined;
    }
    const tenant = { organizationId: found.organizationId };
    const grant = await withTenant(db, tenant, (trx) => getAccessGrant(trx, tenant, found.id));
    if (!grant) return undefined;
    const { end } = await sharedStanding(this.#deps, tenant, grant);
    if (!end) return { tenant, grant };
    // The look at all open grants does this too, but later. A name that was refused stays dead, also when names
    // are turned on again before that.
    await withTenant(db, tenant, (trx) =>
      endShared(trx, tenant, { grantId: grant.id, reason: end, now: clock.now() }),
    );
    if (end === 'disabled') await this.#recordRefusedName(found);
    return undefined;
  }

  /** Somebody still uses a name although names were turned off. The name itself is nowhere in it. */
  async #recordRefusedName({ id, organizationId }: GrantPlace): Promise<void> {
    if (this.#refusedNames.has(id)) return;
    const { db, clock, config } = this.#deps;
    const tenant = { organizationId };
    await withTenant(db, tenant, async (trx) => {
      const grant = await getAccessGrant(trx, tenant, id);
      const session = grant && (await getSession(trx, tenant, grant.sessionId));
      if (!session) return;
      const settings = await loadSettings(trx, tenant, config, { projectId: session.projectId });
      // It was another setting then.
      if (settings['access.sshNamesEnabled'].value) return;
      await appendUserAction(
        trx,
        {
          ...tenant,
          userId: grant.userId,
          action: NAME_REFUSED,
          target: { type: 'session', id: session.id },
          outcome: 'denied',
          detail: { grantId: id, kind: 'ssh', refusal: 'names_off' },
        },
        clock.now(),
      );
      if (this.#refusedNames.size >= MAX_REFUSED_NAMES) this.#refusedNames.clear();
      this.#refusedNames.add(id);
    });
  }

  /** A key says who it is, and the name says which session they want. */
  async #loginByKey(context: PublicKeyAuthContext): Promise<Outcome | 'would do' | undefined> {
    const { db, clock, config } = this.#deps;
    const sessionId = Id.safeParse(context.username).data;
    if (sessionId === undefined) return undefined;
    const { data } = context.key;
    const owners = await findSshKeyOwners(db, {
      fingerprint: fingerprintOf(data),
      publicKey: data.toString('base64'),
    });
    if (owners.length === 0) return undefined;
    if (!context.signature) return 'would do';
    if (!isSigned(context)) return undefined;

    const organizationId = await organizationOfSession(db, sessionId);
    if (organizationId === undefined) return undefined;
    const now = clock.now();
    let refusal: string | undefined;
    for (const { keyId, userId } of owners) {
      const role = await getMembershipRole(db, { organizationId, userId });
      if (!role) continue;
      const ctx: TenantContext = { organizationId, userId, role };
      try {
        const grant = await withTenant(db, ctx, async (trx) => {
          const call = { trx, ctx, now };
          const wanted = { kind: 'ssh', port: null } as const;
          const { session, machine, expiresAt } = await allowAccess(call, config, sessionId, wanted);
          const opened = await createSshGrant(trx, ctx, {
            sessionId,
            machine,
            webSessionId: null,
            sshKeyId: keyId,
            expiresAt,
            now,
          });
          await touchSshKey(trx, { keyId, now });
          await auditOpened(call, session, opened.grant);
          return opened.grant;
        });
        this.#isOwnGrant = true;
        const login = { tenant: { organizationId }, grant };
        // It may have gone while its login was checked.
        if (this.#isClosed) await this.#endGrant(login);
        return login;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        this.#log.info({ sessionId, code: error.code }, 'refused an SSH login');
        // Nobody learns here that a session exists which they may not reach.
        if (error.code !== 'not_found' && error.code !== 'forbidden') refusal = error.message;
      }
    }
    return refusal === undefined ? undefined : { refusal };
  }

  #ready(): void {
    const outcome = this.#outcome;
    if (!outcome) {
      this.end();
      return;
    }
    if ('refusal' in outcome) {
      // Within the time for a login, which goes on.
      this.#explain(outcome.refusal);
      return;
    }
    this.#loggedIn();
    const { grant, tenant } = outcome;
    this.#log = this.#log.child({
      organizationId: tenant.organizationId,
      sessionId: grant.sessionId,
      grantId: grant.id,
    });
    this.#log.info('SSH connected');
    this.#connection = this.#announce(outcome);
    this.#timer = setInterval(() => {
      const silentMs = performance.now() - this.#heardAt;
      if (silentMs > this.#deps.config.YOKE_ACCESS_IDLE_TIMEOUT_SECONDS * 1000) this.end();
      else this.#recheck(outcome);
      if (performance.now() - this.#seenAt >= SSH_SEEN_EVERY_MS) this.#stayThere(outcome);
    }, this.#deps.timings.accessCheckMs);
    this.#client.on('session', (accept, reject) => {
      if (this.#isEnding || this.#channels >= MAX_CHANNELS) reject();
      else this.#serve(outcome, accept());
    });
    this.#client.on('tcpip', (accept, reject, { destIP, destPort }) => {
      // Its own loopback address and nothing behind the machine.
      const isFull = this.#isEnding || this.#channels >= MAX_CHANNELS;
      if (isFull || !LOCAL_NAMES.has(destIP) || !destPort) reject();
      else void this.#join(outcome, { port: destPort }, { accept, reject });
    });
    // Everything else that a client can ask for has no listener, so ssh2 refuses it: ports that lead back to
    // the person's computer, sockets in the file system, agent forwarding and X11.
  }

  /** So that the session shows that somebody is connected. SSH works without it. */
  async #announce({ tenant, grant }: Login): Promise<string | undefined> {
    const { db, clock } = this.#deps;
    try {
      return await withTenant(db, tenant, (trx) =>
        addSshConnection(trx, tenant, { grantId: grant.id, now: clock.now() }),
      );
    } catch (error) {
      this.#log.warn({ err: error }, 'could not list an SSH connection');
      return undefined;
    }
  }
  #stayThere({ tenant }: Login): void {
    this.#seenAt = performance.now();
    void this.#withConnection(async (id) => {
      const { db, clock } = this.#deps;
      await withTenant(db, tenant, (trx) => touchSshConnection(trx, tenant, { id, now: clock.now() }));
    });
  }
  async #withConnection(work: (id: string) => Promise<void>): Promise<void> {
    try {
      const id = await this.#connection;
      if (id !== undefined) await work(id);
    } catch (error) {
      this.#log.warn({ err: error }, 'could not update the list of SSH connections');
    }
  }

  /** Says in the terminal of the person why there is nothing to see. */
  #explain(refusal: string): void {
    this.#client.on('session', (accept) => {
      const session = accept();
      const say = (open: () => ServerChannel | undefined) => {
        fail(open(), refusal);
      };
      session.on('pty', (allow: Answer) => {
        allow?.();
      });
      session.on('shell', say);
      session.on('exec', say);
      session.on('subsystem', say);
    });
  }

  #serve(login: Login, session: ssh2.Session): void {
    let pty: ProcessStart['pty'] = null;
    let connection: MachineConnection | undefined;
    const run = (
      open: () => ServerChannel | undefined,
      reject: (() => void) | undefined,
      wanted: Pick<ProcessStart, 'command' | 'subsystem'>,
    ) => {
      const start = ProcessStart.safeParse({ type: 'start', pty, ...wanted });
      if (!start.success || this.#isEnding) {
        reject?.();
        return;
      }
      // At once, before anything is waited for. OpenSSH sends the input right behind its request, and ssh2
      // drops what arrives for a channel that is not accepted. After an early end of the input it would not
      // even answer any more.
      const channel = open();
      if (!channel) return;
      const requestedPty = pty;
      void this.#join(
        login,
        { start: start.data },
        {
          accept: () => channel,
          reject: () => {
            fail(channel, 'could not ask the machine for a connection');
          },
        },
      ).then((opened) => {
        connection = opened;
        // The window may have changed meanwhile.
        if (pty && pty !== requestedPty) opened?.resize(pty.cols, pty.rows);
      });
    };
    session.on('pty', (accept: Answer, _reject, info) => {
      const { term } = info as { term?: string };
      pty = { ...sizeOf(info), term: term?.slice(0, 64) ?? 'xterm-256color' };
      accept?.();
    });
    session.on('window-change', (accept: Answer, _reject, info) => {
      const { cols, rows } = sizeOf(info);
      if (pty) pty = { ...pty, cols, rows };
      connection?.resize(cols, rows);
      accept?.();
    });
    session.on('shell', (accept, reject) => {
      run(accept, reject, { command: null, subsystem: null });
    });
    session.on('exec', (accept, reject, { command }) => {
      run(accept, reject, { command, subsystem: null });
    });
    session.on('subsystem', (accept, reject, { name }) => {
      if (name === 'sftp') run(accept, reject, { command: null, subsystem: 'sftp' });
      else reject();
    });
  }

  /** Connects one channel of the SSH connection with the machine. */
  async #join(
    { tenant, grant }: Login,
    wanted: { start: ProcessStart } | { port: number },
    channelOf: { accept: () => ServerChannel | undefined; reject: () => void },
  ): Promise<MachineConnection | undefined> {
    this.#channels++;
    let connection: MachineConnection;
    try {
      connection = await this.#hub.connectSsh(tenant, grant, wanted);
    } catch (error) {
      this.#channels--;
      this.#log.error({ err: error }, 'could not ask for a connection to the machine');
      channelOf.reject();
      return undefined;
    }
    connection.once('close', () => {
      this.#channels--;
    });
    const isPort = 'port' in wanted;
    const start = () => {
      const channel = channelOf.accept();
      if (!channel) {
        connection.destroy();
        return;
      }
      this.#pass(connection, channel);
    };
    // A program finds out that nothing listens on a port, as it does on its own computer.
    if (isPort) {
      let opened = false;
      connection.once('open', () => {
        opened = true;
        start();
      });
      connection.on('error', () => {
        if (!opened) channelOf.reject();
      });
    } else start();
    return connection;
  }

  #pass(connection: MachineConnection, channel: ServerChannel): void {
    let ended: ProcessEnd | undefined;
    const heard = () => {
      this.#heardAt = performance.now();
    };
    connection.on('exit', (end: ProcessEnd) => {
      ended = end;
    });
    connection.on('data', heard);
    channel.on('data', heard);
    connection.on('error', (error) => {
      const reason = error instanceof MachineConnectionError ? error.reason : 'closed';
      fail(channel, `the connection to the machine ended (${reason.replaceAll('_', ' ')})`);
    });
    // `end` waits until everything that came before was read.
    const over = Promise.all([once(connection, 'end'), once(connection.stderr, 'end')]);
    over.then(
      () => {
        if (ended?.signal) channel.exit(ended.signal);
        else if (ended) channel.exit(ended.code ?? 255);
        // Read here is not yet sent: a slow client leaves up to 2 MiB in each of the two. A channel closes by
        // itself when its output is through, and `close` would drop the rest.
        channel.stderr.end(() => channel.end());
      },
      // It failed, which was said above.
      () => undefined,
    );
    channel.on('error', () => connection.destroy());
    channel.on('close', () => connection.destroy());
    connection.pipe(channel, { end: false });
    connection.stderr.pipe(channel.stderr, { end: false });
    channel.pipe(connection);
  }

  /** Something changed on which this connection may depend. */
  changed(id: string): void {
    if (!this.#outcome || 'refusal' in this.#outcome) return;
    const { tenant, grant } = this.#outcome;
    const mine = ['', grant.id, grant.sessionId, grant.webSessionId, tenant.organizationId];
    if (mine.includes(id)) this.#recheck(this.#outcome);
  }

  #recheck(login: Login): void {
    this.#checkAgain = true;
    if (this.#checking) return;
    this.#checking = true;
    void this.#check(login).finally(() => {
      this.#checking = false;
    });
  }
  async #check({ tenant, grant }: Login): Promise<void> {
    while (this.#checkAgain && !this.#isClosed) {
      this.#checkAgain = false;
      try {
        const { end } = await sharedStanding(this.#deps, tenant, grant);
        if (!end) continue;
        this.#log.info({ reason: end }, 'cut an SSH connection');
      } catch (error) {
        // Nobody can be sure any more that it is allowed.
        this.#log.error({ err: error }, 'could not check an SSH connection, so it was cut');
      }
      this.end();
      return;
    }
  }

  end(): void {
    this.#isEnding = true;
    this.#client.end();
    // Whoever does not close their side could go on asking for things.
    setTimeout(() => {
      this.#socket.destroy();
    }, CLOSE_GRACE_MS).unref();
  }

  closed(): void {
    this.#isClosed = true;
    clearInterval(this.#timer);
    if (!this.#outcome || 'refusal' in this.#outcome) return;
    this.#log.info('SSH disconnected');
    const { tenant } = this.#outcome;
    void this.#withConnection((id) =>
      withTenant(this.#deps.db, tenant, (trx) => removeSshConnection(trx, tenant, id)),
    );
    if (!this.#isOwnGrant) return;
    this.#endGrant(this.#outcome).catch((error: unknown) => {
      this.#log.warn({ err: error }, 'could not end the grant of an SSH connection');
    });
  }
  async #endGrant({ tenant, grant }: Login): Promise<void> {
    const { db, clock } = this.#deps;
    await withTenant(db, tenant, (trx) =>
      endShared(trx, tenant, { grantId: grant.id, reason: 'closed', now: clock.now() }),
    );
  }
}

function isSigned({ key, blob, signature, hashAlgo }: PublicKeyAuthContext): boolean {
  const parsed = ssh2.utils.parseKey(`${key.algo} ${key.data.toString('base64')}`);
  if (parsed instanceof Error || Array.isArray(parsed) || !blob || !signature) return false;
  // An error, against its type, when the signature cannot be read.
  const answer: unknown = parsed.verify(blob, signature, hashAlgo);
  return answer === true;
}

function fail(channel: ServerChannel | undefined, message: string): void {
  if (!channel) return;
  channel.on('error', () => undefined);
  channel.stderr.write(`yoke: ${message}\r\n`);
  channel.exit(255);
  channel.end();
  channel.close();
}

/** Some programs say 0 for a size that they do not know. */
function sizeOf({ cols, rows }: { cols: number; rows: number }): { cols: number; rows: number } {
  const within = (value: number, otherwise: number) => (value >= 1 && value <= 1_000 ? value : otherwise);
  return { cols: within(cols, DEFAULT_SIZE.cols), rows: within(rows, DEFAULT_SIZE.rows) };
}
