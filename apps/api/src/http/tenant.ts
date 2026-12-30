import { type Organization, type Session, Slug } from '@yoke/contracts';
import {
  getSession,
  holdMembership,
  listUserOrganizations,
  lockSession,
  type TenantContext,
  type Trx,
  type TurnTrigger,
  withTenant,
  withTenantSnapshot,
} from '@yoke/db';
import { allows, can, canAccessSession, type Permission } from '@yoke/domain';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { type ActingFor, auditUserAction } from '../audit.ts';
import { type Authentication, authenticated } from '../auth/authenticate.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError, notFound } from './errors.ts';
import { parse } from './validation.ts';

/** Who acts, with what they may do besides what their role says. */
export interface Caller extends TenantContext {
  /** Set for an API token: all it may do. */
  scopes?: ReadonlySet<Permission>;
  /** Set for an API token that is limited to one project. */
  onlyProjectId?: string;
  /** What acts in the user's place. Nothing for somebody at a browser. */
  via?: ActingFor;
}

/** Something done in an organization: an open transaction and a role read for this request. */
export interface Action {
  trx: Trx;
  ctx: Caller;
  now: Date;
  /** Names it in the logs of every service that goes on with it. */
  requestId?: string;
}
/** An action that a request asks for. */
export interface TenantCall extends Action {
  request: FastifyRequest;
  reply: FastifyReply;
}

export const triggerOf = ({ via }: Caller): TurnTrigger =>
  via === undefined ? 'user' : via.kind === 'webhook' ? 'webhook' : 'api';

const OrganizationParams = z.object({ orgSlug: Slug });
const SessionParams = z.object({ sessionId: z.uuid() });

type Deps = Pick<ApiDependencies, 'db' | 'clock'>;

/** The organization of this name, with the role of the user in it. Undefined for everybody else's. */
export async function organizationOf(
  db: Deps['db'],
  userId: string,
  orgSlug: string,
): Promise<Organization | undefined> {
  return (await listUserOrganizations(db, userId)).find(({ slug }) => slug === orgSlug);
}

async function callerIn(
  db: Deps['db'],
  authentication: Authentication,
  orgSlug: string,
): Promise<Caller | undefined> {
  if (authentication.kind === 'browser') {
    const userId = authentication.user.id;
    const organization = await organizationOf(db, userId, orgSlug);
    return organization && { organizationId: organization.id, userId, role: organization.role };
  }
  const { apiToken } = authentication;
  // A token works in its own organization, whichever others its user belongs to.
  if (apiToken.organizationSlug !== orgSlug) return undefined;
  return {
    organizationId: apiToken.organizationId,
    userId: apiToken.user.id,
    role: apiToken.role,
    scopes: new Set(apiToken.scopes),
    ...(apiToken.projectId !== null && { onlyProjectId: apiToken.projectId }),
    via: { kind: 'api_token', id: apiToken.id },
  };
}

/**
 * Resolves `:orgSlug` for the caller and runs `work` in a transaction of that organization. An
 * organization the caller does not belong to looks like one that does not exist. A refusal is audited
 * after the transaction rolled back.
 *
 * `work` returns the answer and never sends it: before the commit the change may still fail, and the next
 * request of the caller would not see it.
 */
export async function runInTenant<T>(
  { db, clock }: Deps,
  request: FastifyRequest,
  reply: FastifyReply,
  work: (call: TenantCall) => Promise<T>,
  { snapshot = false }: { snapshot?: boolean } = {},
): Promise<T> {
  const params = OrganizationParams.safeParse(request.params);
  const ctx = params.success && (await callerIn(db, authenticated(request), params.data.orgSlug));
  if (!ctx) throw notFound('organization');
  const session = SessionParams.safeParse(request.params).data;
  nameInLogs(request, reply, { organizationId: ctx.organizationId, ...session });
  try {
    const run = snapshot ? withTenantSnapshot : withTenant;
    return await run(db, ctx, async (trx) => {
      const answer = await work({ trx, ctx, request, reply, now: clock.now(), requestId: request.id });
      if (reply.sent) throw new Error('the route sent its answer before the transaction was committed');
      return answer;
    });
  } catch (error) {
    if (error instanceof ApiError && error.denial) {
      const { permission, action = 'permission.denied', detail, targetType, targetId } = error.denial;
      await auditUserAction(db, clock, {
        ...ctx,
        action,
        target: { type: targetType, id: targetId },
        outcome: 'denied',
        detail: {
          ...(permission && { permission }),
          ...detail,
          role: ctx.role,
          route: request.routeOptions.url,
          method: request.method,
        },
      });
    }
    throw error;
  }
}

/** Every line about the request from here on, the last one included, says whom and what it is about. */
export function nameInLogs(
  request: FastifyRequest,
  reply: FastifyReply,
  subject: { organizationId?: string; sessionId?: string },
): void {
  const log = request.log.child(subject);
  request.log = log;
  reply.log = log;
}

export type TenantRoutes = (
  handler: (call: TenantCall) => Promise<unknown>,
) => (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/** Makes route handlers that run inside the request's organization. */
export const tenantRoutes =
  (deps: Deps): TenantRoutes =>
  (handler) =>
  (request, reply) =>
    runInTenant(deps, request, reply, handler);

export function requirePermission(
  { ctx }: Pick<TenantCall, 'ctx'>,
  permission: Permission,
  target: { type: string; id: string | null } = { type: 'organization', id: ctx.organizationId },
): void {
  if (allows(ctx, permission)) return;
  const lacking = can(ctx.role, permission) ? 'the scopes of this token do' : 'your role does';
  throw new ApiError('forbidden', `${lacking} not allow ${permission}`, {
    details: { permission },
    denial: { permission, targetType: target.type, targetId: target.id },
  });
}

/** For what is about the whole organization, which a token for one project knows nothing about. */
export function requireWholeOrganization({ ctx }: Pick<TenantCall, 'ctx'>): void {
  if (ctx.onlyProjectId === undefined) return;
  throw new ApiError('forbidden', 'this token is limited to one project');
}

/**
 * For requests that leave something behind which a removal of the caller has to find. Call it before
 * locking a session.
 */
export async function stayMember({ trx, ctx }: Pick<TenantCall, 'trx' | 'ctx'>): Promise<void> {
  if (!(await holdMembership(trx, ctx))) throw notFound('organization');
}

/** A session the caller may read. One they may not looks like one that does not exist. */
export async function readableSession(
  { trx, ctx }: Pick<TenantCall, 'trx' | 'ctx'>,
  sessionId: string,
): Promise<Session> {
  const session = await getSession(trx, ctx, sessionId);
  if (!session) throw notFound('session');
  if (!canAccessSession(ctx, session, false)) {
    throw notFound('session', {
      permission: 'session.read_all',
      targetType: 'session',
      targetId: sessionId,
    });
  }
  return session;
}

/** A session the caller may change with `permission`, locked until the transaction ends. */
export async function writableSession(
  call: Action,
  sessionId: string,
  permission: Permission,
): Promise<Session> {
  const target = { type: 'session', id: sessionId };
  requirePermission(call, permission, target);
  const locked = await lockSession(call.trx, call.ctx, sessionId);
  // A token may be allowed to change its sessions without being allowed to read them.
  if (locked && canAccessSession(call.ctx, locked, permission)) return locked;
  const session = await readableSession(call, sessionId);
  if (!canAccessSession(call.ctx, session, permission)) {
    throw new ApiError('forbidden', 'only the owner of a session can change it', {
      denial: { permission, targetType: target.type, targetId: target.id },
    });
  }
  return session;
}
export const sessionIdOf = (request: FastifyRequest): string =>
  parse(SessionParams, request.params).sessionId;
