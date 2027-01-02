import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  type AccessEndReason,
  AccessStreamQuery,
  Id,
  MAX_ACCESS_FRAME_BYTES,
  type ProcessStart,
  Slug,
} from '@yoke/contracts';
import {
  addSharedBytes,
  createSharedConnection,
  type Db,
  endAccessGrant,
  findWebSession,
  getAccessGrant,
  listOpenSharedGrants,
  listOverduePages,
  listStaleAccessGrants,
  lockSession,
  markAccessConnected,
  type PageVisitor,
  requestMachineAccess,
  recordAccessBytes,
  setPagePublic,
  sharedBytes,
  type StoredGrant,
  takeAccessMachineToken,
  takeAccessTicket,
  type TenantScope,
  touchSession,
  type Trx,
  withTenant,
} from '@yoke/db';
import { afterServer, countsAsActivity, serverGraceEnd } from '@yoke/domain';
import type { FastifyBaseLogger } from 'fastify';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import { SESSION_COOKIE } from '../auth/authenticate.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { organizationOf } from '../http/tenant.ts';
import { refuseUpgrade } from '../sockets.ts';
import { MachineConnection } from './machine-connection.ts';
import { sharedStanding, type Standing, standingOf, visitorEnd } from './policy.ts';
import { type AccessEnd, AccessRelay } from './relay.ts';

const BROWSER_PATH = /^\/api\/v1\/orgs\/([^/]+)\/sessions\/([^/]+)\/access\/([^/]+)\/stream$/;
const MACHINE_PATH = /^\/runtime\/v1\/access\/([^/]+)$/;
/** So that a relay that is about to end by itself says why, and not the sweep. */
const SWEEP_GRACE_MS = 10_000;

const BrowserParams = z.tuple([Slug, Id, Id]);

export type HubDeps = Pick<ApiDependencies, 'db' | 'clock' | 'config' | 'timings'> & {
  parseCookies: (header: string) => Record<string, string | undefined>;
};

/** Records in one place that a grant is over, with what went through it. */
export function auditAccessEnd(
  trx: Trx,
  tenant: TenantScope,
  grant: StoredGrant,
  { bytes, now }: { bytes: { toMachine: number; fromMachine: number }; now: Date },
): Promise<void> {
  return appendUserAction(
    trx,
    {
      ...tenant,
      userId: grant.userId,
      action: 'access.ended',
      target: { type: 'session', id: grant.sessionId },
      detail: {
        ...describeGrant(grant),
        reason: grant.endReason,
        connected: grant.connectedAt !== null,
        bytesToMachine: bytes.toMachine,
        bytesFromMachine: bytes.fromMachine,
      },
    },
    now,
  );
}
export const describeGrant = (grant: StoredGrant) => ({
  grantId: grant.id,
  kind: grant.kind,
  ...(grant.port !== null && { port: grant.port }),
  ...(grant.kind === 'desktop' && { viewOnly: grant.viewOnly, clipboard: grant.clipboard }),
  ...(grant.label !== null && { label: grant.label }),
  ...(grant.isPublic && { public: true }),
  ...(grant.sshKeyId !== null && { sshKeyId: grant.sshKeyId }),
  generation: grant.generation,
});

/** What allows many connections, and which no api instance holds by itself. */
export const isShared = ({ kind }: StoredGrant): boolean => kind === 'page' || kind === 'ssh';

/** Ends a page or SSH, and through the notification every connection. False when it had ended before. */
export async function endShared(
  trx: Trx,
  tenant: TenantScope,
  { grantId, reason, now }: { grantId: string; reason: AccessEndReason; now: Date },
): Promise<{ grant: StoredGrant | undefined; ended: boolean }> {
  const result = await endAccessGrant(trx, tenant, { grantId, reason, now });
  if (result.ended && result.grant) {
    // Of the connections that are over. What is cut now is in their own rows.
    await auditAccessEnd(trx, tenant, result.grant, { bytes: await sharedBytes(trx, tenant, grantId), now });
  }
  return result;
}

/** What a page has to do because its server did not come back. Looks again, because it may just have. */
function settleServer(db: Db, tenant: TenantScope, page: StoredGrant, now: Date): Promise<void> {
  return withTenant(db, tenant, async (trx) => {
    // As when the machine reports.
    if (!(await lockSession(trx, tenant, page.sessionId))) return;
    const grant = await getAccessGrant(trx, tenant, page.id);
    if (!grant || grant.endedAt) return;
    const step = afterServer(grant, now);
    if (step === 'end') await endShared(trx, tenant, { grantId: grant.id, reason: 'server_stopped', now });
    if (step !== 'make_private') return;
    const changed = await setPagePublic(trx, tenant, { grantId: grant.id, isPublic: false });
    if (!changed) return;
    await appendUserAction(
      trx,
      {
        ...tenant,
        userId: grant.userId,
        action: 'access.made_private',
        target: { type: 'session', id: grant.sessionId },
        // Nobody did this.
        detail: { ...describeGrant(changed), reason: 'server_stopped' },
      },
      now,
    );
  });
}

/** Ends the pages of a session whose time is over, so that their names are free again. */
export async function endOverdue(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, now }: { sessionId: string; now: Date },
): Promise<void> {
  for (const grantId of await listOverduePages(trx, tenant, { sessionId, now })) {
    await endShared(trx, tenant, { grantId, reason: 'expired', now });
  }
}

/** The access that goes through this process. Both sockets of a grant have to arrive here. */
export class AccessHub {
  readonly #deps: HubDeps;
  readonly #log: FastifyBaseLogger;
  readonly #server = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_ACCESS_FRAME_BYTES,
    perMessageDeflate: false,
  });
  readonly #relays = new Map<string, AccessRelay>();
  readonly #publicOrigin: string;
  readonly #listeners = new Set<(id: string) => void>();
  #sweep: NodeJS.Timeout | undefined;
  /** Pages whose server is gone, until their patience with it ends. */
  readonly #waiting = new Map<string, NodeJS.Timeout>();
  #closing = false;

  constructor(deps: HubDeps, log: FastifyBaseLogger) {
    this.#deps = deps;
    this.#log = log;
    this.#publicOrigin = new URL(deps.config.YOKE_PUBLIC_URL).origin;
  }

  start(): void {
    this.#sweep = setInterval(() => {
      this.sweep().catch((error: unknown) => {
        this.#log.warn({ err: error }, 'could not look for access grants that nobody ended');
      });
    }, this.#deps.timings.accessSweepMs);
  }

  /** Calls back with the ID of what changed, or with nothing when it may be anything. */
  onChange(listener: (id: string) => void): void {
    this.#listeners.add(listener);
  }

  /** Takes the payload of `ACCESS_CHANGES_CHANNEL` or `RIGHTS_CHANGES_CHANNEL`. */
  changed(id: string): void {
    for (const listener of this.#listeners) listener(id);
    for (const relay of this.#relays.values()) if (id === '' || relay.dependsOn.has(id)) relay.recheck();
    this.#checkShared(id).catch((error: unknown) => {
      this.#log.warn({ err: error }, 'could not check the open pages and SSH grants');
    });
  }

  /** Every instance does this, because none holds them. Ending one twice changes nothing. */
  async #checkShared(changed = ''): Promise<void> {
    const { db, clock } = this.#deps;
    for (const { id, organizationId } of await listOpenSharedGrants(db, { changed, now: clock.now() })) {
      const tenant = { organizationId };
      const grant = await withTenant(db, tenant, (trx) => getAccessGrant(trx, tenant, id));
      if (!grant || grant.endReason) continue;
      const reason = (await sharedStanding(this.#deps, tenant, grant)).end;
      if (reason === null || reason === 'server_stopped') {
        // Without a lock for the many pages that have their server.
        if (afterServer(grant, clock.now())) await settleServer(db, tenant, grant, clock.now());
        this.#waitForServer(grant);
        continue;
      }
      await withTenant(db, tenant, (trx) =>
        endShared(trx, tenant, { grantId: id, reason, now: clock.now() }),
      );
    }
  }

  /** So that a page goes when it is time. The sweep does it when this process was not there to wait. */
  #waitForServer(grant: StoredGrant): void {
    const waitMs = (serverGraceEnd(grant)?.getTime() ?? 0) - this.#deps.clock.now().getTime();
    clearTimeout(this.#waiting.get(grant.id));
    this.#waiting.delete(grant.id);
    if (waitMs <= 0 || this.#closing) return;
    const timer = setTimeout(() => {
      this.#waiting.delete(grant.id);
      this.#checkShared(grant.id).catch((error: unknown) => {
        this.#log.warn({ err: error }, 'could not check a page whose server is gone');
      });
    }, waitMs);
    this.#waiting.set(grant.id, timer.unref());
  }

  /**
   * A new connection to the port of a page. Lives no longer than the page, and than the rights of who looks
   * at it. `visitor` is null for a page that is public.
   */
  connectPage(
    tenant: TenantScope,
    page: StoredGrant,
    visitor: PageVisitor | null,
  ): Promise<MachineConnection> {
    return this.#connectShared(tenant, page, {
      kind: 'port',
      port: page.port,
      ...(visitor && { webSessionId: visitor.webSessionId }),
      standing: async () => {
        const standing = await sharedStanding(this.#deps, tenant, page);
        if (standing.end || visitor === null) return standing;
        return { ...standing, end: await visitorEnd(this.#deps, tenant, page, visitor) };
      },
    });
  }

  /** A process or a port for somebody who logged in with SSH. */
  connectSsh(
    tenant: TenantScope,
    grant: StoredGrant,
    wanted: { start: ProcessStart } | { port: number },
  ): Promise<MachineConnection> {
    const connection =
      'port' in wanted
        ? ({ kind: 'port', port: wanted.port } as const)
        : ({ kind: 'exec', port: null, start: wanted.start } as const);
    return this.#connectShared(tenant, grant, {
      ...connection,
      // One silent program is no reason to cut it off while others are busy. The login has a limit.
      idleTimeoutMs: Infinity,
      standing: async () => {
        const standing = await sharedStanding(this.#deps, tenant, grant);
        if (standing.end || connection.kind === 'exec') return standing;
        return sharedStanding(this.#deps, tenant, grant, connection);
      },
    });
  }

  /** One command that a person lets the platform run, under a grant for a terminal that no browser gets. */
  connectCommand(tenant: TenantScope, grant: StoredGrant, command: string): Promise<MachineConnection> {
    return this.#connectShared(tenant, grant, {
      kind: 'exec',
      port: null,
      start: { type: 'start', pty: null, command, subsystem: null },
      standing: () => standingOf(this.#deps, tenant, grant, { signedIn: true }),
    });
  }

  async #connectShared(
    tenant: TenantScope,
    parent: StoredGrant,
    {
      kind,
      port,
      webSessionId,
      ...rest
    }: {
      kind: 'port' | 'exec';
      port: number | null;
      webSessionId?: string;
      start?: ProcessStart;
      idleTimeoutMs?: number;
      standing: () => Promise<Standing>;
    },
  ): Promise<MachineConnection> {
    const { db, clock, config } = this.#deps;
    const dialUrl = config.YOKE_API_INSTANCE_URL ?? null;
    const input = { parent, kind, port, dialUrl, now: clock.now(), ...(webSessionId && { webSessionId }) };
    const grant = await withTenant(db, tenant, (trx) => createSharedConnection(trx, tenant, input));
    const connection = new MachineConnection({ isProcess: kind === 'exec' });
    this.#open(connection.far, tenant, grant, { parent, ...rest });
    if (this.#closing) this.#relays.get(grant.id)?.end('platform_unavailable');
    return connection;
  }

  async close(): Promise<void> {
    this.#closing = true;
    clearInterval(this.#sweep);
    for (const timer of this.#waiting.values()) clearTimeout(timer);
    this.#waiting.clear();
    const relays = [...this.#relays.values()];
    for (const relay of relays) relay.end('platform_unavailable');
    await Promise.all(relays.map(({ ended }) => ended));
    this.#server.close();
  }

  /** Handles an upgrade request when its path is about access. */
  upgrade(path: string, request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const browser = BROWSER_PATH.exec(path);
    const machine = MACHINE_PATH.exec(path);
    if (!browser && !machine) return false;
    socket.on('error', () => undefined);
    const work = this.#closing
      ? Promise.resolve(503)
      : browser
        ? this.#browserArrives(browser.slice(1), request, socket, head)
        : this.#machineArrives(machine?.[1] ?? '', request, socket, head);
    work
      .catch((error: unknown) => {
        this.#log.error({ err: error }, 'could not open an access connection');
        return 500;
      })
      .then((refused) => {
        if (refused !== undefined) refuseUpgrade(socket, refused);
      })
      .catch(() => undefined);
    return true;
  }

  /** Returns the HTTP status of a refusal. */
  async #browserArrives(
    params: string[],
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<number | undefined> {
    const { db, clock, config, parseCookies } = this.#deps;
    // Browsers send cookies with a WebSocket of any page, and always say which page it was.
    if (request.headers.origin !== this.#publicOrigin) {
      this.#log.warn('refused an access connection from another origin');
      return 403;
    }
    const cookie = parseCookies(request.headers.cookie ?? '')[SESSION_COOKIE];
    const signIn = async () =>
      cookie === undefined ? undefined : await findWebSession(db, { token: cookie, now: clock.now() });
    const webSession = await signIn();
    if (!webSession) return 401;
    const parsed = BrowserParams.safeParse(params);
    const { searchParams } = new URL(request.url ?? '', 'http://api');
    const query = AccessStreamQuery.safeParse(Object.fromEntries(searchParams)).data;
    if (!parsed.success) return 404;
    if (!query) return 403;
    const [slug, sessionId, grantId] = parsed.data;
    const organization = await organizationOf(db, webSession.user.id, slug);
    if (!organization) return 404;
    const tenant = { organizationId: organization.id };
    if ('resume' in query) {
      const relay = this.#relays.get(grantId);
      // Of this process only: the shell is gone with the api that held it.
      const isTheirs = relay?.tenant.organizationId === tenant.organizationId;
      if (!isTheirs || !relay.mayResume({ sessionId, webSessionId: webSession.id }, query)) return 403;
      if (socket.destroyed) return 503;
      this.#server.handleUpgrade(request, socket, head, (webSocket) => {
        relay.resume(webSocket, 'replay' in query ? null : query.from);
      });
      return undefined;
    }
    const grant = await withTenant(db, tenant, (trx) =>
      takeAccessTicket(trx, tenant, {
        grantId,
        sessionId,
        webSessionId: webSession.id,
        ticket: query.ticket,
        dialUrl: config.YOKE_API_INSTANCE_URL ?? null,
        now: clock.now(),
      }),
    );
    if (!grant) {
      this.#log.warn({ grantId }, 'refused an access ticket');
      return 403;
    }
    if (socket.destroyed || this.#closing) {
      await this.#recordEnd(tenant, grant.id, 'closed', { toMachine: 0, fromMachine: 0 });
      return 503;
    }
    this.#server.handleUpgrade(request, socket, head, (webSocket) => {
      this.#open(webSocket, tenant, grant, {
        flows: query.flow !== undefined,
        standing: async () =>
          standingOf(this.#deps, tenant, grant, {
            signedIn: (await signIn()) !== undefined,
          }),
      });
    });
    return undefined;
  }

  #open(
    browser: AccessEnd,
    tenant: TenantScope,
    grant: StoredGrant,
    /** `parent`: what this is one connection of. The audit log has that only. */
    {
      parent,
      flows = false,
      start,
      idleTimeoutMs,
      standing,
    }: {
      parent?: StoredGrant;
      flows?: boolean;
      start?: ProcessStart;
      idleTimeoutMs?: number;
      standing: () => Promise<Standing>;
    },
  ): void {
    const { db, clock, timings, config } = this.#deps;
    const relay = new AccessRelay({
      tenant,
      grant,
      dependsOn: new Set([
        grant.id,
        ...(parent ? [parent.id] : []),
        grant.sessionId,
        ...(grant.webSessionId === null ? [] : [grant.webSessionId]),
        tenant.organizationId,
      ]),
      browser,
      flows,
      ...(start && { start }),
      clock,
      timings,
      idleTimeoutMs: idleTimeoutMs ?? config.YOKE_ACCESS_IDLE_TIMEOUT_SECONDS * 1000,
      log: this.#log.child({
        organizationId: tenant.organizationId,
        grantId: grant.id,
        sessionId: grant.sessionId,
      }),
      check: standing,
      onActivity: async (at) => {
        if (!countsAsActivity(grant.kind === 'desktop' ? 'desktop_open' : 'terminal_input')) return;
        await withTenant(db, tenant, (trx) => touchSession(trx, tenant, grant.sessionId, at));
      },
      onConnected: () =>
        withTenant(db, tenant, async (trx) => {
          const now = clock.now();
          let first = await markAccessConnected(trx, tenant, { grantId: grant.id, now });
          if (parent) first = await markAccessConnected(trx, tenant, { grantId: parent.id, now });
          if (!first) return;
          await appendUserAction(
            trx,
            {
              ...tenant,
              userId: grant.userId,
              action: 'access.connected',
              target: { type: 'session', id: grant.sessionId },
              detail: describeGrant(parent ?? grant),
            },
            now,
          );
        }),
      onEnded: async (reason, bytes) => {
        this.#relays.delete(grant.id);
        await this.#recordEnd(tenant, grant.id, reason, bytes);
      },
    });
    this.#relays.set(grant.id, relay);
    // Only now, because the machine may answer at once.
    withTenant(db, tenant, (trx) => requestMachineAccess(trx, tenant, grant.machineId)).catch(
      (error: unknown) => {
        this.#log.error({ err: error }, 'could not ask a machine to open access');
        relay.end('platform_unavailable');
      },
    );
  }

  async #machineArrives(
    grantId: string,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<number | undefined> {
    const { db, clock } = this.#deps;
    const relay = this.#relays.get(grantId);
    // Another replica may hold the browser's socket.
    if (!relay?.waitsForMachine) return 404;
    const token = /^bearer +(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    if (token === undefined) return 401;
    const taken = await withTenant(db, relay.tenant, (trx) =>
      takeAccessMachineToken(trx, relay.tenant, { grantId, token, now: clock.now() }),
    );
    if (!taken) {
      this.#log.warn({ grantId }, 'refused the token of a machine for access');
      return 401;
    }
    this.#server.handleUpgrade(request, socket, head, (webSocket) => {
      relay.attachMachine(webSocket);
    });
    return undefined;
  }

  /** Every grant has one entry with its end, whoever ended it. */
  #recordEnd(
    tenant: TenantScope,
    grantId: string,
    reason: AccessEndReason,
    bytes: { toMachine: number; fromMachine: number },
  ): Promise<void> {
    const { db, clock } = this.#deps;
    return withTenant(db, tenant, async (trx) => {
      const now = clock.now();
      const { grant } = await endAccessGrant(trx, tenant, { grantId, reason, now });
      if (!grant) return;
      await recordAccessBytes(trx, tenant, { grantId, ...bytes });
      if (grant.parentGrantId === null) await auditAccessEnd(trx, tenant, grant, { bytes, now });
      else await addSharedBytes(trx, tenant, { grantId: grant.parentGrantId, ...bytes });
    });
  }

  /** Ends grants that were never used, and those of an instance that is gone. */
  async sweep(): Promise<void> {
    const { db, clock } = this.#deps;
    const now = clock.now();
    const stale = await listStaleAccessGrants(db, { now: new Date(now.getTime() - SWEEP_GRACE_MS) });
    for (const { id, organizationId } of stale) await endStale(db, { organizationId }, id, now);
    await this.#checkShared();
  }
}

const endStale = (db: Db, tenant: TenantScope, grantId: string, now: Date): Promise<void> =>
  withTenant(db, tenant, async (trx) => {
    const held = await getAccessGrant(trx, tenant, grantId);
    if (held && isShared(held)) {
      await endShared(trx, tenant, { grantId, reason: 'expired', now });
      return;
    }
    const reason = held?.ticketUsedAt ? 'expired' : 'unused';
    const { grant, ended } = await endAccessGrant(trx, tenant, { grantId, reason, now });
    // A connection of a page or of SSH is in the trace of that.
    if (!ended || grant?.parentGrantId !== null) return;
    await auditAccessEnd(trx, tenant, grant, { bytes: { toMachine: 0, fromMachine: 0 }, now });
  });
