import {
  Id,
  PullRequestText,
  RemoveRepositoryQuery,
  RepositoryAction,
  SessionRepositoryInput,
  SessionRepositoryQuery,
} from '@yoke/contracts';
import { getRepositoryOperation } from '@yoke/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ApiDependencies } from '../dependencies.ts';
import type { GitAccounts } from '../git-accounts.ts';
import { notFound } from '../http/errors.ts';
import { idempotent } from '../http/idempotency.ts';
import {
  readableSession,
  runInTenant,
  sessionIdOf,
  stayMember,
  type TenantCall,
  type TenantRoutes,
  writableSession,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import {
  addRepository,
  askRepository,
  type InSession,
  openPullRequest,
  refreshPullRequest,
  removeRepository,
  repositoryView,
  viewOperation,
} from '../session-repository.ts';

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config'>;
const Slug = z.object({ orgSlug: z.string() });
const RepositoryParams = z.object({ repositoryId: Id });
const OperationParams = z.object({ operationId: Id });

/**
 * What a session does in its repositories: its changes, commits, pushes and pull requests. `?repositoryId=`
 * names one of several; without it, a request is about the first.
 */
export function registerSessionRepositoryRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  deps: Deps,
  git: GitAccounts,
): void {
  const { config } = deps;
  registerSessionRepositoriesRoutes(app, tenant, deps);
  const view = async (call: TenantCall) => {
    const session = await readableSession(call, sessionIdOf(call.request));
    return repositoryView(call, config, session, {
      orgSlug: orgSlugOf(call.request),
      repositoryId: repositoryIdOf(call.request),
    });
  };

  app.get('/sessions/:sessionId/repository', tenant(view));

  // The machine does it, so the answer comes later. Looking at files is for the owner too: it wakes no
  // machine, but it keeps one busy.
  app.post(
    '/sessions/:sessionId/repository/operations',
    tenant(async (call) => {
      await stayMember(call);
      const session = await writableSession(call, sessionIdOf(call.request), 'repository.change');
      const action = parse(RepositoryAction, call.request.body);
      call.reply.code(202);
      const asked = { action, repositoryId: repositoryIdOf(call.request) };
      return idempotent(call, asked, async () => ({
        ...(await askRepository(call, config, session, asked)),
      }));
    }),
  );

  app.get(
    '/sessions/:sessionId/repository/operations/:operationId',
    tenant(async (call) => {
      const { trx, ctx, now, request } = call;
      const { operationId } = parse(OperationParams, request.params);
      const { id: sessionId } = await readableSession(call, sessionIdOf(request));
      const operation = await getRepositoryOperation(trx, ctx, { sessionId, operationId });
      // What is in the files is for whoever asked, also when others can read the session.
      const isOfOther = operation?.action.kind === 'diff' && operation.requestedBy !== ctx.userId;
      if (!operation || isOfOther) throw notFound('operation');
      return viewOperation(operation, now);
    }),
  );

  // Safe to repeat: there is at most one open pull request for a branch.
  app.post('/sessions/:sessionId/repository/pull-request', async (request, reply) => {
    const inSession: InSession = (work) =>
      runInTenant(deps, request, reply, async (call) => {
        await stayMember(call);
        return work(call, await writableSession(call, sessionIdOf(request), 'repository.change'));
      });
    const text = await inSession(() => Promise.resolve(parse(PullRequestText, request.body)));
    await openPullRequest({ config, git }, inSession, text, { repositoryId: repositoryIdOf(request) });
    return runInTenant(deps, request, reply, view);
  });

  app.post('/sessions/:sessionId/repository/pull-request/refresh', async (request, reply) => {
    const { ctx, sessionId } = await runInTenant(deps, request, reply, async (call) => {
      const session = await writableSession(call, sessionIdOf(request), 'repository.change');
      return { ctx: call.ctx, sessionId: session.id };
    });
    await refreshPullRequest({ ...deps, git }, ctx, { sessionId, repositoryId: repositoryIdOf(request) });
    return runInTenant(deps, request, reply, view);
  });
}

/** Which repositories an open session has. */
function registerSessionRepositoriesRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  { config }: Pick<Deps, 'config'>,
): void {
  app.post(
    '/sessions/:sessionId/repositories',
    tenant(async (call) => {
      await stayMember(call);
      const session = await writableSession(call, sessionIdOf(call.request), 'repository.change');
      const input = parse(SessionRepositoryInput, call.request.body);
      call.reply.code(201);
      return idempotent(call, input, async () => ({
        ...(await addRepository(call, config, session, input)),
      }));
    }),
  );

  app.delete(
    '/sessions/:sessionId/repositories/:repositoryId',
    tenant(async (call) => {
      await stayMember(call);
      const session = await writableSession(call, sessionIdOf(call.request), 'repository.change');
      const { repositoryId } = parse(RepositoryParams, call.request.params);
      const { files } = parse(RemoveRepositoryQuery, call.request.query);
      return removeRepository(call, session, { repositoryId, files });
    }),
  );
}

const orgSlugOf = (request: FastifyRequest): string => parse(Slug, request.params).orgSlug;
const repositoryIdOf = (request: FastifyRequest): string | undefined =>
  parse(SessionRepositoryQuery, request.query).repositoryId;
