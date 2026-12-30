import {
  type AccessGrant,
  type AccessKind,
  type AccessOpened,
  type AccessRefusal,
  type AccessState,
  Id,
  OpenAccess,
  OpenPage,
  type Session,
} from '@yoke/contracts';
import {
  createAccessGrant,
  createPageGrant,
  createPageTicket,
  endAccessGrant,
  getAccessGrant,
  listOpenAccessGrants,
  listUserRefs,
  lockSession,
  type Machine,
  type StoredGrant,
  toAccessGrant,
} from '@yoke/db';
import {
  ACCESS_SWITCH,
  ACCESS_TICKET_SECONDS,
  accessExpiry,
  accessRefusal,
  allows,
  desktopOffer,
  MAX_OPEN_GRANTS,
  type ResolvedSettings,
} from '@yoke/domain';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditAccessEnd, describeGrant, endPage } from '../access/hub.ts';
import { pageAddress } from '../access/page-front.ts';
import { messagePage, NOT_YOURS } from '../access/page-messages.ts';
import { accessRequest } from '../access/policy.ts';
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
import { refusedBy } from '../settings.ts';

const GrantParams = z.object({ grantId: Id });

interface Wanted {
  kind: AccessKind;
  port: number | null;
  viewOnly?: boolean;
}

/** For the sentences of a refusal. */
const SWITCHED_OFF: Record<AccessKind, string> = {
  terminal: 'the web terminal is',
  port: 'port forwarding is',
  page: 'port forwarding is',
  desktop: 'the desktop is',
};
const NOT_SUPPORTED: Record<AccessKind, string> = {
  terminal: 'this machine cannot offer a terminal',
  port: 'this machine cannot forward ports',
  page: 'this machine cannot forward ports',
  desktop: 'this machine cannot show a desktop',
};

/** Tells somebody why they may not open access, in words. */
function refused(
  refusal: AccessRefusal,
  sessionId: string,
  { kind, port, viewOnly }: Wanted,
  settings: ResolvedSettings,
): ApiError {
  const denial = {
    permission: 'session.access',
    targetType: 'session',
    targetId: sessionId,
    detail: { kind, ...(port !== null && { port }), refusal },
  } as const;
  switch (refusal) {
    case 'permission':
      return new ApiError('forbidden', 'your role does not allow session.access', { denial });
    case 'not_owner':
      return new ApiError('forbidden', 'only the owner of a session can reach its machine', { denial });
    case 'disabled': {
      const key = ACCESS_SWITCH[kind];
      if (kind === 'desktop' && !viewOnly && settings[key].value) {
        const control = 'access.desktopControl';
        const message = 'the desktop can only be watched here';
        return refusedBy('not_allowed_by_policy', message, control, settings[control]);
      }
      const message = `${SWITCHED_OFF[kind]} turned off here`;
      return refusedBy('not_allowed_by_policy', message, key, settings[key]);
    }
    case 'port_not_allowed': {
      const key = 'access.allowedPorts';
      const allowed = settings[key];
      return refusedBy('not_allowed_by_policy', `port ${String(port)} is not allowed`, key, allowed, {
        allowed: allowed.value,
      });
    }
    case 'session_ended':
      return new ApiError('session_closed', 'the session has ended');
    case 'machine_not_running':
      return new ApiError('machine_not_running', 'the machine of the session is not running');
    case 'not_supported':
      return new ApiError('not_supported_by_machine', NOT_SUPPORTED[kind]);
    case 'not_configured':
      return new ApiError('not_implemented', 'this installation has no address for pages of a machine');
  }
}

async function withUsers(call: TenantCall, grants: readonly StoredGrant[]): Promise<AccessGrant[]> {
  const users = await listUserRefs(
    call.trx,
    call.ctx,
    grants.map(({ userId }) => userId),
  );
  const webSessionId = atBrowser(call.request);
  return grants.map((grant) => toAccessGrant(grant, { user: users.get(grant.userId) ?? null, webSessionId }));
}

async function grantOf(call: TenantCall, sessionId: string): Promise<StoredGrant> {
  const { grantId } = parse(GrantParams, call.request.params);
  const grant = await getAccessGrant(call.trx, call.ctx, grantId);
  if (grant?.sessionId !== sessionId) throw notFound('access grant');
  return grant;
}

/** For people at a browser only: a grant belongs to a sign-in and ends with it. */
function atBrowser(request: FastifyRequest): string {
  return signedIn(request).id;
}

interface Allowed {
  session: Session;
  machine: Machine;
  settings: ResolvedSettings;
  open: StoredGrant[];
  expiresAt: Date;
}

/** What access needs that the caller may open now. Throws why not. Holds the session's lock. */
async function allowAccess(call: TenantCall, config: ApiConfig, wanted: Wanted): Promise<Allowed> {
  const { trx, ctx, now, request } = call;
  await stayMember(call);
  // Locked, so that grants are counted one by one.
  await lockSession(trx, ctx, sessionIdOf(request));
  const session = await readableSession(call, sessionIdOf(request));
  const asked = await accessRequest(trx, ctx, config, { actor: ctx, session, ...wanted });
  const refusal = accessRefusal(asked) ?? unconfigured(config, wanted.kind);
  if (refusal) throw refused(refusal, session.id, wanted, asked.settings);
  const { machine, settings } = asked;
  if (!machine) throw new Error('access was allowed without a machine');
  const open = await listOpenAccessGrants(trx, ctx, { sessionId: session.id, now });
  if (open.length >= MAX_OPEN_GRANTS) {
    throw new ApiError(
      'conflict',
      `this session already has ${String(open.length)} open terminals, ports and desktops`,
    );
  }
  const expiresAt = accessExpiry(now, settings['access.maxGrantSeconds'].value, machine.lifetimeDeadlineAt);
  return { session, machine, settings, open, expiresAt };
}
const unconfigured = (config: ApiConfig, kind: AccessKind): AccessRefusal | null =>
  kind === 'page' && config.YOKE_PORTS_URL === undefined ? 'not_configured' : null;

const auditOpened = ({ trx, ctx, now }: TenantCall, session: Session, grant: StoredGrant) =>
  appendUserAction(
    trx,
    {
      ...ctx,
      action: 'access.opened',
      target: { type: 'session', id: session.id },
      detail: {
        ...describeGrant(grant),
        expiresAt: grant.expiresAt.toISOString(),
        ownSession: session.ownerUserId === ctx.userId,
      },
    },
    now,
  );

/** Access to the machine of a session (ADR 0018). The bytes go through `AccessHub`. */
export function registerAccessRoutes(app: FastifyInstance, tenant: TenantRoutes, config: ApiConfig): void {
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
      return {
        terminal: offer('terminal'),
        port: offer('port'),
        page: offer('page'),
        desktop: desktopOffer(asked),
        allowedPorts: asked.settings['access.allowedPorts'].value,
        grants: await withUsers(call, await listOpenAccessGrants(trx, ctx, { sessionId: session.id, now })),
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
      const { session, machine, settings, expiresAt } = await allowAccess(call, config, wanted);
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
      const [view] = await withUsers(call, [grant]);
      if (!view) throw new Error('unreachable');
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
    tenant(async (call): Promise<AccessGrant | undefined> => {
      atBrowser(call.request);
      const session = await readableSession(call, sessionIdOf(call.request));
      return (await withUsers(call, [await grantOf(call, session.id)]))[0];
    }),
  );

  app.post(
    '/sessions/:sessionId/pages',
    tenant(async (call): Promise<AccessGrant | undefined> => {
      const { trx, ctx, now, request, reply } = call;
      const webSessionId = atBrowser(request);
      const { port, label = null } = parse(OpenPage, request.body);
      const { session, machine, expiresAt, open } = await allowAccess(call, config, { kind: 'page', port });
      if (
        open.some(
          (grant) => grant.kind === 'page' && grant.port === port && grant.webSessionId === webSessionId,
        )
      ) {
        throw new ApiError('conflict', `port ${String(port)} is already open`);
      }
      const grant = await createPageGrant(trx, ctx, {
        sessionId: session.id,
        machine,
        webSessionId,
        port,
        label,
        expiresAt,
        now,
      });
      await auditOpened(call, session, grant);
      reply.code(201);
      return (await withUsers(call, [grant]))[0];
    }),
  );

  /**
   * A link for a new tab. It holds nothing secret and leads to the page through a ticket that works
   * once, so it can stay in a history. Answers with a page for people, whatever happens.
   */
  const addressFor = tenant(async (call): Promise<string | undefined> => {
    const { trx, ctx, now, request } = call;
    const webSessionId = atBrowser(request);
    const session = await readableSession(call, sessionIdOf(request));
    const page = await grantOf(call, session.id);
    const { YOKE_PORTS_URL: base } = config;
    const usable = page.kind === 'page' && !page.endedAt && page.expiresAt > now;
    if (!usable || page.webSessionId !== webSessionId || base === undefined) return undefined;
    const expiresAt = new Date(now.getTime() + ACCESS_TICKET_SECONDS * 1000);
    const ticket = await createPageTicket(trx, ctx, { grantId: page.id, expiresAt, now });
    return pageAddress(base, page, ctx, ticket);
  });
  app.get('/sessions/:sessionId/pages/:grantId/open', async (request, reply) => {
    // Answers only after the ticket is stored, because the browser comes back with it at once.
    const address = (await addressFor(request, reply)) as string | undefined;
    if (address === undefined) {
      reply.hijack();
      messagePage(reply.raw, 410, NOT_YOURS);
      return reply;
    }
    return reply
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .redirect(address, 303);
  });

  /** Ending it again changes nothing. */
  app.delete(
    '/sessions/:sessionId/access/:grantId',
    tenant(async (call): Promise<AccessGrant | undefined> => {
      const { trx, ctx, now, request } = call;
      atBrowser(request);
      const session = await readableSession(call, sessionIdOf(request));
      const before = await grantOf(call, session.id);
      const own = before.userId === ctx.userId;
      // The owner of a session decides who is on its machine, and so do admins.
      if (!own && !(session.ownerUserId === ctx.userId && allows(ctx, 'session.access'))) {
        requirePermission(call, 'access.manage', { type: 'session', id: session.id });
      }
      const reason = own || session.ownerUserId === ctx.userId ? 'ended_by_user' : 'ended_by_admin';
      const end = before.kind === 'page' ? endPage : endAccessGrant;
      const { grant, ended } = await end(trx, ctx, { grantId: before.id, reason, now });
      if (!grant) throw notFound('access grant');
      if (ended) {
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
      }
      return (await withUsers(call, [grant]))[0];
    }),
  );
}
