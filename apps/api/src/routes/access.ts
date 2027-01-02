import {
  type AccessGrant,
  type AccessKind,
  type AccessOpened,
  type AccessState,
  ChangePage,
  Id,
  OpenAccess,
  OpenPage,
  type Session,
  type SshEnded,
  type SshOpened,
} from '@yoke/contracts';
import {
  createAccessGrant,
  createPageGrant,
  createSshGrant,
  describeSshLogins,
  endAccessGrant,
  getAccessGrant,
  getCurrentMachine,
  hasSshKey,
  listOpenAccessGrants,
  listUserRefs,
  lockSession,
  setPagePublic,
  type StoredGrant,
  toAccessGrant,
} from '@yoke/db';
import {
  ACCESS_TICKET_SECONDS,
  accessRefusal,
  allows,
  desktopOffer,
  pageListens,
  serverGoneAt,
} from '@yoke/domain';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditAccessEnd, describeGrant, endOverdue, endShared, isShared } from '../access/hub.ts';
import { addressOfPage } from '../access/page-front.ts';
import { allowAccess, auditOpened, refused, unconfigured } from '../access/open.ts';
import { accessRequest } from '../access/policy.ts';
import type { SshAddress } from '../access/ssh/address.ts';
import { appendUserAction } from '../audit.ts';
import { signedIn } from '../auth/authenticate.ts';
import type { ApiConfig } from '../config.ts';
import { ApiError, notFound } from '../http/errors.ts';
import {
  readableSession,
  requirePermission,
  sessionIdOf,
  stayMember,
  type TenantCall,
  type TenantRoutes,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';

const GrantParams = z.object({ grantId: Id });

async function withUsers(
  call: TenantCall,
  grants: readonly StoredGrant[],
  { YOKE_PORTS_URL: base }: ApiConfig,
): Promise<AccessGrant[]> {
  const users = await listUserRefs(
    call.trx,
    call.ctx,
    grants.map(({ userId }) => userId),
  );
  const logins = await describeSshLogins(call.trx, call.ctx, { grants, now: call.now });
  const webSessionId = atBrowser(call.request);
  const page = grants.find(({ kind }) => kind === 'page');
  const machine = page && (await getCurrentMachine(call.trx, call.ctx, page.sessionId));
  return grants.map((grant) =>
    toAccessGrant(grant, {
      user: users.get(grant.userId) ?? null,
      webSessionId,
      address: addressOfPage(base, grant),
      listens: grant.kind === 'page' ? pageListens(grant, machine) : null,
      ssh: logins.get(grant.id) ?? null,
    }),
  );
}

/** Everybody may see only what somebody decided to show, and not whatever listens there next. */
const nothingToShow = (port: number | null) =>
  new ApiError('conflict', `nothing listens on port ${String(port)}, so it cannot be made public now`);

async function grantOf(call: TenantCall, sessionId: string): Promise<StoredGrant> {
  const { grantId } = parse(GrantParams, call.request.params);
  const grant = await getAccessGrant(call.trx, call.ctx, grantId);
  if (grant?.sessionId !== sessionId) throw notFound('access grant');
  return grant;
}

/** For people at a browser only. */
function atBrowser(request: FastifyRequest): string {
  return signedIn(request).id;
}

/** Access to the machine of a session (ADR 0018). The bytes go through `AccessHub`. */
export function registerAccessRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  config: ApiConfig,
  ssh: SshAddress | undefined,
): void {
  const viewOf = async (call: TenantCall, grant: StoredGrant): Promise<AccessGrant> => {
    const [view] = await withUsers(call, [grant], config);
    if (!view) throw new Error('unreachable');
    return view;
  };

  app.get(
    '/sessions/:sessionId/access',
    tenant(async (call): Promise<AccessState> => {
      const { trx, ctx, now, request } = call;
      atBrowser(request);
      const session = await readableSession(call, sessionIdOf(request));
      const asked = await accessRequest(trx, ctx, config, { actor: ctx, session, kind: 'terminal' });
      const offer = (kind: AccessKind) => {
        const refusal = accessRefusal({ ...asked, kind }) ?? unconfigured(config, kind);
        return { available: refusal === null, refusal };
      };
      const open = await listOpenAccessGrants(trx, ctx, { sessionId: session.id, now });
      const { machine, settings } = asked;
      const sshOffer = offer('ssh');
      return {
        terminal: offer('terminal'),
        port: offer('port'),
        page: offer('page'),
        ssh: {
          ...sshOffer,
          names: settings['access.sshNamesEnabled'].value,
          hasKey: await hasSshKey(trx, ctx.userId),
          directory: sshOffer.available ? (machine?.directory ?? null) : null,
        },
        desktop: desktopOffer(asked),
        allowedPorts: settings['access.allowedPorts'].value,
        publicPages: settings['access.publicPortsEnabled'].value,
        listening: machine?.status === 'running' ? machine.listening : [],
        sshServer: ssh?.server ?? null,
        grants: await withUsers(call, open, config),
      };
    }),
  );

  app.post(
    '/sessions/:sessionId/access',
    tenant(async (call): Promise<AccessOpened> => {
      const { trx, ctx, now, request, reply } = call;
      const webSessionId = atBrowser(request);
      const input = parse(OpenAccess, request.body);
      const viewOnly = input.kind === 'desktop' && input.viewOnly;
      const wanted = { kind: input.kind, port: input.kind === 'port' ? input.port : null, viewOnly };
      const { session, machine, settings, expiresAt } = await allowAccess(
        call,
        config,
        sessionIdOf(request),
        wanted,
      );
      const { grant, ticket } = await createAccessGrant(trx, ctx, {
        sessionId: session.id,
        machine,
        webSessionId,
        ...wanted,
        clipboard: input.kind === 'desktop' && !viewOnly && settings['access.desktopClipboard'].value,
        expiresAt,
        ticketExpiresAt: new Date(now.getTime() + ACCESS_TICKET_SECONDS * 1000),
        now,
      });
      await auditOpened(call, session, grant);
      const view = await viewOf(call, grant);
      const { orgSlug } = request.params as { orgSlug: string };
      reply.code(201);
      return {
        grant: view,
        ticket,
        ticketExpiresAt: grant.ticketExpiresAt.toISOString(),
        streamPath: `/api/v1/orgs/${orgSlug}/sessions/${session.id}/access/${grant.id}/stream`,
      };
    }),
  );

  app.get(
    '/sessions/:sessionId/access/:grantId',
    tenant(async (call): Promise<AccessGrant> => {
      atBrowser(call.request);
      const session = await readableSession(call, sessionIdOf(call.request));
      return viewOf(call, await grantOf(call, session.id));
    }),
  );

  app.post(
    '/sessions/:sessionId/pages',
    tenant(async (call): Promise<AccessGrant> => {
      const { trx, ctx, now, request, reply } = call;
      const webSessionId = atBrowser(request);
      const body = parse(OpenPage, request.body);
      const { port, label = null, public: isPublic = false, followsServer = false } = body;
      const wanted = { kind: 'page', port, isPublic } as const;
      const { session, machine, expiresAt, open } = await allowAccess(
        call,
        config,
        sessionIdOf(request),
        wanted,
      );
      // One address for one port, whoever opened it.
      if (open.some((grant) => grant.kind === 'page' && grant.port === port)) {
        throw new ApiError('conflict', `port ${String(port)} is already open`);
      }
      const goneAt = serverGoneAt({ port, followsServer, serverGoneAt: null }, machine, now);
      if (isPublic && goneAt) throw nothingToShow(port);
      await endOverdue(trx, ctx, { sessionId: session.id, now });
      const grant = await createPageGrant(trx, ctx, {
        sessionId: session.id,
        machine,
        webSessionId,
        port,
        label,
        isPublic,
        followsServer,
        serverGoneAt: goneAt,
        expiresAt,
        now,
      });
      await auditOpened(call, session, grant);
      reply.code(201);
      return viewOf(call, grant);
    }),
  );

  /** For whoever opened it and for the owner of the session, if they could open it like that themselves. */
  app.patch(
    '/sessions/:sessionId/pages/:grantId',
    tenant(async (call): Promise<AccessGrant> => {
      const { trx, ctx, now, request } = call;
      atBrowser(request);
      const { public: isPublic } = parse(ChangePage, request.body);
      await stayMember(call);
      const session = await readableSession(call, sessionIdOf(request));
      const page = await grantOf(call, session.id);
      if (page.kind !== 'page') throw notFound('page');
      if (page.userId !== ctx.userId && session.ownerUserId !== ctx.userId) {
        requirePermission(call, 'access.manage', { type: 'session', id: session.id });
      }
      const wanted = { kind: 'page', port: page.port, isPublic } as const;
      const asked = await accessRequest(trx, ctx, config, { actor: ctx, session, ...wanted });
      const refusal = accessRefusal(asked);
      if (refusal) throw refused(refusal, session.id, wanted, asked.settings);
      if (isPublic && !page.isPublic && page.serverGoneAt) throw nothingToShow(page.port);
      const changed = await setPagePublic(trx, ctx, { grantId: page.id, isPublic });
      if (!changed) throw new ApiError('conflict', 'this page is closed');
      if (page.isPublic !== isPublic) {
        await appendUserAction(
          trx,
          {
            ...ctx,
            action: isPublic ? 'access.made_public' : 'access.made_private',
            target: { type: 'session', id: session.id },
            detail: describeGrant(changed),
          },
          now,
        );
      }
      return viewOf(call, changed);
    }),
  );

  /** Lets the person's own SSH programs in, until the grant ends (ADR 0039). */
  app.post(
    '/sessions/:sessionId/ssh',
    tenant(async (call): Promise<SshOpened> => {
      const { trx, ctx, now, request, reply } = call;
      const webSessionId = atBrowser(request);
      const wanted = { kind: 'ssh', port: null, byName: true } as const;
      const { session, machine, expiresAt, open } = await allowAccess(
        call,
        config,
        sessionIdOf(request),
        wanted,
      );
      if (!ssh) throw new Error('SSH was allowed without an address');
      // Names that nobody used are of no use to anybody but a thief.
      for (const { id, ...before } of open) {
        if (before.kind !== 'ssh' || before.webSessionId !== webSessionId || before.connectedAt) continue;
        await endShared(trx, ctx, { grantId: id, reason: 'closed', now });
      }
      const { grant, login } = await createSshGrant(trx, ctx, {
        sessionId: session.id,
        machine,
        webSessionId,
        sshKeyId: null,
        expiresAt,
        now,
      });
      await auditOpened(call, session, grant);
      reply.code(201);
      return {
        grant: await viewOf(call, grant),
        server: ssh.server,
        username: login,
        directory: machine.directory,
      };
    }),
  );

  const mayEnd = ({ ctx }: TenantCall, session: Session, grant: StoredGrant): boolean =>
    grant.userId === ctx.userId ||
    (session.ownerUserId === ctx.userId && allows(ctx, 'session.access')) ||
    allows(ctx, 'access.manage');

  /** Ends it if it is still open, and cuts what goes through it. */
  const revoke = async ({ trx, ctx, now }: TenantCall, session: Session, before: StoredGrant) => {
    const isTheirs = before.userId === ctx.userId || session.ownerUserId === ctx.userId;
    const reason = isTheirs ? 'ended_by_user' : 'ended_by_admin';
    const end = isShared(before) ? endShared : endAccessGrant;
    const { grant, ended } = await end(trx, ctx, { grantId: before.id, reason, now });
    if (!grant) throw notFound('access grant');
    if (!ended) return { grant, ended };
    await appendUserAction(
      trx,
      {
        ...ctx,
        action: 'access.revoked',
        target: { type: 'session', id: session.id },
        detail: { ...describeGrant(grant), reason, grantedTo: grant.userId },
      },
      now,
    );
    // Otherwise the instance that holds the sockets records the end, with what went through.
    if (!grant.ticketUsedAt) {
      await auditAccessEnd(trx, ctx, grant, { bytes: { toMachine: 0, fromMachine: 0 }, now });
    }
    return { grant, ended };
  };

  /** Ends every SSH login of the session that the caller may end. A key can log in again. */
  app.delete(
    '/sessions/:sessionId/ssh',
    tenant(async (call): Promise<SshEnded> => {
      const { trx, ctx, now, request } = call;
      atBrowser(request);
      // As when one is opened, so that none comes in between.
      await lockSession(trx, ctx, sessionIdOf(request));
      const session = await readableSession(call, sessionIdOf(request));
      const open = await listOpenAccessGrants(trx, ctx, { sessionId: session.id, now });
      let count = 0;
      for (const grant of open) {
        if (grant.kind !== 'ssh' || !mayEnd(call, session, grant)) continue;
        if ((await revoke(call, session, grant)).ended) count++;
      }
      return { ended: count };
    }),
  );

  /** Ending it again changes nothing. */
  app.delete(
    '/sessions/:sessionId/access/:grantId',
    tenant(async (call): Promise<AccessGrant> => {
      atBrowser(call.request);
      const session = await readableSession(call, sessionIdOf(call.request));
      const before = await grantOf(call, session.id);
      // The owner of a session decides who is on its machine, and so do admins.
      if (!mayEnd(call, session, before)) {
        requirePermission(call, 'access.manage', { type: 'session', id: session.id });
      }
      return viewOf(call, (await revoke(call, session, before)).grant);
    }),
  );
}
