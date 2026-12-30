import { PageName } from '@yoke/contracts';
import { createPageTicket, findWebSession, withTenant } from '@yoke/db';
import { ACCESS_TICKET_SECONDS } from '@yoke/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { describeGrant } from '../access/hub.ts';
import { addressOfPage, entranceOf, type PageFront } from '../access/page-front.ts';
import { messagePage, NOT_YOURS } from '../access/page-messages.ts';
import { visitorEnd } from '../access/policy.ts';
import { appendUserAction } from '../audit.ts';
import { SESSION_COOKIE } from '../auth/authenticate.ts';
import { isLocalPath } from '../auth/return-to.ts';
import type { ApiDependencies } from '../dependencies.ts';

const Query = z.object({ path: z.string().max(4_000).refine(isLocalPath).catch('/') });

/**
 * Where a page sends somebody whom it does not know (ADR 0038). It has another host name than the product,
 * so only here can it be seen who that is. Leads back with a ticket that works once. Answers with a page
 * for people, and the same one for a page that does not exist and for one that they may not see.
 */
export function registerPageRoutes(app: FastifyInstance, deps: ApiDependencies, pages: PageFront): void {
  const { db, clock, config } = deps;
  app.get<{ Params: { name: string } }>('/api/v1/pages/:name', async (request, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const now = clock.now();
    const token = request.cookies[SESSION_COOKIE];
    const webSession = token === undefined ? undefined : await findWebSession(db, { token, now });
    if (!webSession) {
      return reply.redirect(`/auth/login?${new URLSearchParams({ returnTo: request.url }).toString()}`, 303);
    }
    const place = PageName.safeParse(request.params.name).success
      ? await pages.placeOf(request.params.name)
      : undefined;
    const visitor = { userId: webSession.user.id, webSessionId: webSession.id };
    const address = place && addressOfPage(config.YOKE_PORTS_URL, place.page);
    if (!place || !address || (await visitorEnd(deps, place.tenant, place.page, visitor)) !== null) {
      reply.hijack();
      messagePage(reply.raw, 404, NOT_YOURS);
      return reply;
    }
    const { tenant, page } = place;
    const ticket = await withTenant(db, tenant, async (trx) => {
      if (visitor.userId !== page.userId) {
        await appendUserAction(
          trx,
          {
            ...tenant,
            userId: visitor.userId,
            action: 'access.page_visited',
            target: { type: 'session', id: page.sessionId },
            detail: describeGrant(page),
          },
          now,
        );
      }
      const expiresAt = new Date(now.getTime() + ACCESS_TICKET_SECONDS * 1000);
      return createPageTicket(trx, tenant, { grantId: page.id, visitor, expiresAt, now });
    });
    return reply.redirect(entranceOf(address, ticket, Query.parse(request.query).path), 303);
  });

  /**
   * Whether the proxy may get a certificate for this name. Only for names of pages that are open, so that
   * nobody can have one made for every name that they can think of. The proxy does not pass this path on.
   */
  app.get<{ Querystring: { domain?: string } }>('/internal/ports/certificate', async (request, reply) => {
    const allowed = await pages.hasPageAt((request.query.domain ?? '').toLowerCase());
    return reply.code(allowed ? 200 : 404).send();
  });
}
