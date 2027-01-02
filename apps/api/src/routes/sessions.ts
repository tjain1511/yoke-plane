import {
  CreateSession,
  DeleteSessions,
  MoveSession,
  type SessionDeletions,
  SessionDeletionsQuery,
  SessionListQuery,
  UpdateSession,
  WakeMachine,
} from '@yoke/contracts';
import {
  appendEvent,
  countSessionDeletions,
  listSessions,
  markSessionSeen,
  pinSession,
  unpinSession,
  updateSession,
} from '@yoke/db';
import { DELETION_DELAYED_SECONDS } from '@yoke/domain';
import type { FastifyInstance } from 'fastify';
import { appendUserAction } from '../audit.ts';
import { signedIn } from '../auth/authenticate.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { notFound } from '../http/errors.ts';
import { idempotent } from '../http/idempotency.ts';
import {
  nameInLogs,
  readableSession,
  requirePermission,
  sessionIdOf,
  stayMember,
  type TenantCall,
  type TenantRoutes,
  writableSession,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { applyChoice, chooseForTurns } from '../turn-choice.ts';
import { clearSession } from '../session-clear.ts';
import { deleteSession, deleteSessions } from '../session-deletion.ts';
import { endSession, raiseSessionEnded } from '../session-end.ts';
import { pauseMachine, wakeMachine } from '../session-machine.ts';
import { moveSession } from '../session-move.ts';
import { startSession } from '../session-start.ts';
import { loadSettings } from '../settings.ts';

export function registerSessionRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  deps: Pick<ApiDependencies, 'config' | 'attachments'>,
): void {
  const { config } = deps;
  app.get(
    '/sessions',
    tenant(async (call) => {
      const query = parse(SessionListQuery, call.request.query);
      const { owner, limit, projectId, status, search, pinned, cursor } = query;
      requirePermission(call, owner === 'all' ? 'session.read_all' : 'session.read_own');
      return listSessions(call.trx, call.ctx, {
        owner,
        limit,
        ...(projectId !== undefined && { projectId }),
        // Together with another project, this finds nothing.
        ...(call.ctx.onlyProjectId !== undefined && { onlyProjectId: call.ctx.onlyProjectId }),
        ...(status !== undefined && { status }),
        ...(search !== undefined && { search }),
        ...(pinned !== undefined && { pinned }),
        ...(cursor !== undefined && { cursor }),
      });
    }),
  );

  app.post(
    '/sessions',
    tenant(async (call) => {
      requirePermission(call, 'session.create');
      await stayMember(call);
      const input = parse(CreateSession, call.request.body);
      call.reply.code(201);
      return idempotent(call, input, async () => {
        const { session } = await startSession(call, deps, input);
        nameInLogs(call.request, call.reply, { sessionId: session.id });
        return session;
      });
    }),
  );

  app.get(
    '/sessions/:sessionId',
    tenant((call) => readableSession(call, sessionIdOf(call.request))),
  );

  app.patch(
    '/sessions/:sessionId',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      const before = await writableSession(call, sessionIdOf(call.request), 'session.message');
      const { title, status, ...change } = parse(UpdateSession, call.request.body);
      const whose = { projectId: before.projectId, userId: before.ownerUserId };
      const choice =
        Object.keys(change).length > 0 &&
        chooseForTurns(await loadSettings(trx, ctx, config, whose), before.harness, change, before);
      const renamed = await updateSession(trx, ctx, before.id, { title, status });
      if (!renamed) throw notFound('session');
      const session = choice ? await applyChoice(call, renamed, choice) : renamed;
      if (session.title === before.title && session.status === before.status) return session;
      await appendEvent(trx, ctx, {
        sessionId: session.id,
        event: { v: 1, type: 'session.updated', session },
      });
      if (session.status === 'archived' && before.status !== 'archived') {
        await raiseSessionEnded(trx, ctx, session.id);
      }
      const action =
        session.status === before.status
          ? 'session.update'
          : session.status === 'archived'
            ? 'session.archive'
            : 'session.reopen';
      await appendUserAction(trx, { ...ctx, action, target: { type: 'session', id: session.id } }, now);
      return session;
    }),
  );

  // Personal marks of whoever reads the session: they change nothing about it, so nothing is audited.
  // Only for a person at a browser, because a program has no list to look at.
  const mark = (change: (call: TenantCall, sessionId: string) => Promise<void>) =>
    tenant(async (call) => {
      signedIn(call.request);
      const { id } = await readableSession(call, sessionIdOf(call.request));
      await change(call, id);
      call.reply.code(204);
    });
  app.put(
    '/sessions/:sessionId/pin',
    mark(({ trx, ctx, now }, sessionId) => pinSession(trx, ctx, { sessionId, now })),
  );
  app.delete(
    '/sessions/:sessionId/pin',
    mark(({ trx, ctx }, sessionId) => unpinSession(trx, ctx, sessionId)),
  );
  app.put(
    '/sessions/:sessionId/seen',
    mark(({ trx, ctx, now }, sessionId) => markSessionSeen(trx, ctx, { sessionId, now })),
  );

  // Archives the session and asks for its machine to be destroyed. The conversation stays, and can
  // continue on a new machine once the session is reopened.
  app.post(
    '/sessions/:sessionId/end',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      const before = await writableSession(call, sessionIdOf(call.request), 'session.end');
      const { session, machineId } = await endSession(trx, ctx, before, 'user_ended', now);
      await appendUserAction(
        trx,
        {
          ...ctx,
          action: 'session.end',
          target: { type: 'session', id: session.id },
          detail: { machineId },
        },
        now,
      );
      call.reply.code(202);
      return session;
    }),
  );

  // For good. The session is gone at once; its machine and its content follow.
  app.delete(
    '/sessions/:sessionId',
    tenant((call) => {
      call.reply.code(202);
      return deleteSession(call, sessionIdOf(call.request));
    }),
  );

  app.post(
    '/sessions/delete',
    tenant((call) => {
      const { sessionIds } = parse(DeleteSessions, call.request.body);
      call.reply.code(202);
      return deleteSessions(call, sessionIds);
    }),
  );

  // Nobody sees a deleted session any more, so this is how people learn that one keeps a machine.
  app.get(
    '/session-deletions',
    tenant((call): Promise<SessionDeletions> => {
      const { owner } = parse(SessionDeletionsQuery, call.request.query);
      requirePermission(call, owner === 'all' ? 'session.read_all' : 'session.read_own');
      const delayedBefore = new Date(call.now.getTime() - DELETION_DELAYED_SECONDS * 1000);
      const { onlyProjectId } = call.ctx;
      return countSessionDeletions(call.trx, call.ctx, { owner, onlyProjectId, delayedBefore });
    }),
  );

  app.post(
    '/sessions/:sessionId/move',
    tenant(async (call) => {
      const session = await writableSession(call, sessionIdOf(call.request), 'session.message');
      const input = parse(MoveSession, call.request.body);
      call.reply.code(202);
      return idempotent(call, input, () => moveSession(call, config, session, input));
    }),
  );

  // Without a message, to work on the machine itself: with a terminal, its desktop or its files.
  app.post(
    '/sessions/:sessionId/machine/wake',
    tenant(async (call) => {
      await stayMember(call);
      const session = await writableSession(call, sessionIdOf(call.request), 'session.message');
      const input = parse(WakeMachine, call.request.body ?? {});
      call.reply.code(202);
      return idempotent(call, input, () => wakeMachine(call, config, session, input));
    }),
  );

  // Asking again changes nothing.
  app.post(
    '/sessions/:sessionId/machine/pause',
    tenant(async (call) => {
      const session = await writableSession(call, sessionIdOf(call.request), 'session.message');
      call.reply.code(202);
      return pauseMachine(call, session);
    }),
  );

  app.post(
    '/sessions/:sessionId/clear',
    tenant(async (call) => {
      const session = await writableSession(call, sessionIdOf(call.request), 'session.message');
      return idempotent(call, null, () => clearSession(call, session));
    }),
  );
}
