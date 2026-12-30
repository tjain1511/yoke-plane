import type { Session, SessionSnapshot } from '@yoke/contracts';
import {
  getLastEventSeq,
  getMembershipRole,
  getSession,
  listEvents,
  listActivities,
  listPendingApprovals,
  listTimeline,
  listUnfinishedTurns,
  withTenant,
} from '@yoke/db';
import { canAccessSession, isTurnActive } from '@yoke/domain';
import type { FastifyInstance } from 'fastify';
import { type Authentication, authenticated } from '../auth/authenticate.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError } from '../http/errors.ts';
import { type Caller, readableSession, runInTenant, sessionIdOf, type TenantCall } from '../http/tenant.ts';
import { EventStream, type ReadEvents } from '../stream/event-stream.ts';
import type { SessionStreams } from '../stream/session-streams.ts';

/** How many folded events a snapshot carries. Older ones come from the timeline route. */
const SNAPSHOT_EVENTS = 200;

/**
 * Everything a client needs to draw the session, as of the returned `seq`. All of it is read at one
 * moment, so the stream goes on after `seq` without a gap or a repeat, whoever writes meanwhile.
 */
async function snapshot(
  { trx, ctx }: TenantCall,
  session: Session,
): Promise<{ seq: number; event: SessionSnapshot }> {
  const turns = await listUnfinishedTurns(trx, ctx, session.id);
  const turn = turns.find(({ status }) => isTurnActive(status)) ?? turns[0];
  const approvals = await listPendingApprovals(trx, ctx, session.id);
  const { items, hasMore } = await listTimeline(trx, ctx, { sessionId: session.id, limit: SNAPSHOT_EVENTS });
  const event: SessionSnapshot = {
    v: 1,
    type: 'snapshot',
    session,
    timeline: items,
    hasMore,
    messages: items.flatMap(({ event }) =>
      event.type === 'message.created' || event.type === 'message.completed' ? event.message : [],
    ),
    pendingApprovals: approvals.map(({ approval }) => approval),
    activities: await listActivities(trx, ctx, session.id),
    activeTurn: turn ? { id: turn.id, status: turn.status, waiting: turn.waitingSince !== null } : null,
  };
  return { seq: await getLastEventSeq(trx, ctx, session.id), event };
}

function resumeCursor(header: string | string[] | undefined): number | undefined {
  if (header === undefined || header === '') return undefined;
  if (typeof header !== 'string' || !/^\d{1,15}$/.test(header)) {
    throw new ApiError('validation_failed', 'Last-Event-ID must be a sequence number');
  }
  return Number(header);
}

/** Reads the next events, checking every time that the user may still see them. */
const reader =
  ({ db }: ApiDependencies, { stillValid }: Authentication, caller: Caller, sessionId: string): ReadEvents =>
  async (afterSeq) => {
    if (!(await stillValid())) return 'gone';
    const role = await getMembershipRole(db, caller);
    if (!role) return 'gone';
    return withTenant(db, caller, async (trx) => {
      const session = await getSession(trx, caller, sessionId);
      if (!session || !canAccessSession({ ...caller, role }, session, false)) return 'gone';
      return listEvents(trx, caller, { sessionId, afterSeq, limit: 200 });
    });
  };

export function registerEventRoutes(
  app: FastifyInstance,
  deps: ApiDependencies,
  streams: SessionStreams,
): void {
  app.get('/sessions/:sessionId/events', async (request, reply) => {
    const resumeAfter = resumeCursor(request.headers['last-event-id']);
    const { tenant, session, first } = await runInTenant(
      deps,
      request,
      reply,
      async (call) => {
        const visible = await readableSession(call, sessionIdOf(request));
        return {
          tenant: call.ctx,
          session: visible,
          first: resumeAfter === undefined ? await snapshot(call, visible) : undefined,
        };
      },
      { snapshot: true },
    );

    reply.hijack();
    // The client left while the snapshot was read.
    if (reply.raw.destroyed) return;
    const stream = new EventStream({
      response: reply.raw,
      read: reader(deps, authenticated(request), tenant, session.id),
      afterSeq: first?.seq ?? resumeAfter ?? 0,
      timings: deps.timings,
      log: request.log,
      onClose: () => {
        streams.remove(session.id, stream);
      },
    });
    streams.add(session.id, stream);
    stream.start(first);
  });
}
