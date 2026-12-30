import {
  CreatePersonalToken,
  CreateServiceToken,
  type ApiTokenView,
  type CreatedApiToken,
  Id,
  type ServiceRole,
} from '@yoke/contracts';
import {
  createApiToken,
  getProject,
  listActiveSessionIds,
  listApiTokens,
  listUserOrganizations,
  lockSession,
  revokeApiToken,
  withTenant,
} from '@yoke/db';
import { allows, can } from '@yoke/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import { signedIn } from '../auth/authenticate.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { type Action, requirePermission, stayMember, type TenantRoutes } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { endSession } from '../session-end.ts';
import { loadSettings, refusedBy } from '../settings.ts';

const TokenParams = z.object({ tokenId: Id });
const DAY_MS = 86_400_000;

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config'>;
const shown = ({ userId: _userId, ...view }: ApiTokenView & { userId: string }): ApiTokenView => view;

async function create(
  call: Action,
  { config }: Deps,
  input: Omit<CreatePersonalToken, 'organizationId'>,
  serviceRole?: ServiceRole,
): Promise<CreatedApiToken> {
  const { trx, ctx, now } = call;
  await stayMember(call);
  const settings = await loadSettings(trx, ctx, config, { userId: ctx.userId });
  const enabled = settings['api.tokensEnabled'];
  if (!enabled.value) {
    throw refusedBy('not_allowed_by_policy', 'API tokens are turned off here', 'api.tokensEnabled', enabled);
  }
  const longest = settings['api.maxTokenLifetimeDays'];
  if (input.expiresInDays > longest.value) {
    const message = `a token may last ${String(longest.value)} days at most`;
    throw refusedBy('not_allowed_by_policy', message, 'api.maxTokenLifetimeDays', longest, {
      limit: longest.value,
    });
  }
  if (input.projectId !== undefined && !(await getProject(trx, ctx, input.projectId))) {
    throw notFound('project');
  }
  const role = serviceRole ?? ctx.role;
  const useless = input.scopes.filter((scope) => !can(role, scope));
  if (useless.length > 0) {
    throw new ApiError('validation_failed', `the role ${role} does not allow ${useless.join(', ')}`, {
      details: { fields: [{ path: 'scopes', message: `not allowed for ${role}: ${useless.join(', ')}` }] },
    });
  }
  const { id, token } = await createApiToken(trx, ctx, {
    name: input.name,
    scopes: input.scopes,
    projectId: input.projectId,
    expiresAt: new Date(now.getTime() + input.expiresInDays * DAY_MS),
    now,
    ...(serviceRole && { serviceRole }),
  });
  await appendUserAction(
    trx,
    {
      ...ctx,
      action: 'token.create',
      target: { type: 'api_token', id },
      detail: {
        kind: serviceRole ? 'service' : 'personal',
        ...(serviceRole && { role: serviceRole }),
        scopes: input.scopes,
        projectId: input.projectId ?? null,
        expiresInDays: input.expiresInDays,
      },
    },
    now,
  );
  const [view] = await listApiTokens(trx, ctx, { id, now });
  if (!view) throw new Error('the new token is missing');
  return { ...shown(view), token };
}

/** Works at once. A service token's sessions end with it, because nobody else could end them. */
async function revoke(call: Action, token: ApiTokenView & { userId: string }): Promise<ApiTokenView> {
  const { trx, ctx, now } = call;
  if (await revokeApiToken(trx, ctx, { tokenId: token.id, now })) {
    let ended = 0;
    if (token.kind === 'service') {
      for (const sessionId of await listActiveSessionIds(trx, ctx, token.userId)) {
        const session = await lockSession(trx, ctx, sessionId);
        if (!session) continue;
        await endSession(trx, ctx, session, 'user_ended', now);
        ended++;
      }
    }
    await appendUserAction(
      trx,
      {
        ...ctx,
        action: 'token.revoke',
        target: { type: 'api_token', id: token.id },
        detail: { kind: token.kind, sessionsEnded: ended },
      },
      now,
    );
  }
  const [after] = await listApiTokens(trx, ctx, { id: token.id, now });
  if (!after) throw notFound('token');
  return shown(after);
}

/**
 * Tokens of the organization. Only a person at a browser makes or revokes tokens, here and below: a
 * stolen token must not be able to make itself last. Creating takes no `Idempotency-Key`, because its
 * record would hold the token.
 */
export function registerTokenRoutes(app: FastifyInstance, tenant: TenantRoutes, deps: Deps): void {
  app.get(
    '/tokens',
    tenant(async (call) => {
      signedIn(call.request);
      requirePermission(call, 'token.manage');
      const items = await listApiTokens(call.trx, call.ctx, { now: call.now });
      return { items: items.map(shown), nextCursor: null };
    }),
  );

  app.post(
    '/tokens',
    tenant(async (call) => {
      signedIn(call.request);
      requirePermission(call, 'token.manage');
      const { role, ...input } = parse(CreateServiceToken, call.request.body);
      call.reply.code(201);
      return create(call, deps, input, role);
    }),
  );

  app.delete(
    '/tokens/:tokenId',
    tenant(async (call) => {
      signedIn(call.request);
      requirePermission(call, 'token.manage');
      const { tokenId } = parse(TokenParams, call.request.params);
      const [token] = await listApiTokens(call.trx, call.ctx, { id: tokenId, now: call.now });
      if (!token) throw notFound('token');
      return revoke(call, token);
    }),
  );
}

/** The caller's own tokens, in all of their organizations. */
export function registerPersonalTokenRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, clock } = deps;

  /** Runs in every organization of the user where they may have tokens. */
  const everywhere = async <T>(userId: string, work: (call: Action) => Promise<T>): Promise<T[]> => {
    const results: T[] = [];
    for (const { id: organizationId, role } of await listUserOrganizations(db, userId)) {
      const ctx = { organizationId, userId, role };
      if (!allows(ctx, 'token.manage_own')) continue;
      results.push(await withTenant(db, ctx, (trx) => work({ trx, ctx, now: clock.now() })));
    }
    return results;
  };
  const own = ({ trx, ctx, now }: Action, id?: string) =>
    listApiTokens(trx, ctx, { kind: 'personal', userId: ctx.userId, now, ...(id !== undefined && { id }) });

  app.get('/me/tokens', async (request) => {
    const items = (await everywhere(signedIn(request).user.id, (call) => own(call))).flat();
    items.sort((a, b) => (a.id < b.id ? 1 : -1));
    return { items: items.map(shown), nextCursor: null };
  });

  app.post('/me/tokens', async (request, reply) => {
    const { user } = signedIn(request);
    const { organizationId, ...input } = parse(CreatePersonalToken, request.body);
    const organizations = await listUserOrganizations(db, user.id);
    const organization = organizations.find(({ id }) => id === organizationId);
    if (!organization) throw notFound('organization');
    const ctx = { organizationId, userId: user.id, role: organization.role };
    reply.code(201);
    return withTenant(db, ctx, (trx) => {
      const call = { trx, ctx, now: clock.now() };
      requirePermission(call, 'token.manage_own');
      return create(call, deps, input);
    });
  });

  app.delete('/me/tokens/:tokenId', async (request) => {
    const { user } = signedIn(request);
    const { tokenId } = parse(TokenParams, request.params);
    const [revoked] = (
      await everywhere(user.id, async (call) => {
        const [token] = await own(call, tokenId);
        return token && revoke(call, token);
      })
    ).filter((token) => token !== undefined);
    if (!revoked) throw notFound('token');
    return revoked;
  });
}
