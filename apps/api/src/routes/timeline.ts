import { type SessionEventEnvelope, TimelineQuery } from '@yoke/contracts';
import { listTimeline } from '@yoke/db';
import type { FastifyInstance } from 'fastify';
import { readableSession, sessionIdOf, type TenantRoutes } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';

/** What came before a snapshot's timeline. A page is oldest first; its cursor is the next `before`. */
export function registerTimelineRoutes(app: FastifyInstance, tenant: TenantRoutes): void {
  app.get(
    '/sessions/:sessionId/timeline',
    tenant(async (call) => {
      const { before, limit } = parse(TimelineQuery, call.request.query);
      const session = await readableSession(call, sessionIdOf(call.request));
      const { items, hasMore } = await listTimeline(call.trx, call.ctx, {
        sessionId: session.id,
        beforeSeq: before,
        limit,
      });
      const nextCursor = hasMore ? String(items[0]?.seq) : null;
      return { items, nextCursor } satisfies { items: SessionEventEnvelope[]; nextCursor: string | null };
    }),
  );
}
