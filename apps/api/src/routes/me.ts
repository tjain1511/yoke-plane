import { type Me, type Organization, SetActiveOrganization } from '@yoke/contracts';
import { listUserOrganizations, setActiveOrganization } from '@yoke/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { auditUserAction } from '../audit.ts';
import { authenticated, signedIn } from '../auth/authenticate.ts';
import { csrfToken, type SessionKeys } from '../auth/keys.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { notFound } from '../http/errors.ts';
import { parse } from '../http/validation.ts';
import { isPlatformAdmin } from './settings.ts';

export function registerMeRoutes(app: FastifyInstance, deps: ApiDependencies, keys: SessionKeys): void {
  const { db, clock } = deps;

  const organizationsOf = async (request: FastifyRequest): Promise<Organization[]> => {
    const authentication = authenticated(request);
    const all = await listUserOrganizations(db, authentication.user.id);
    return authentication.kind === 'browser'
      ? all
      : all.filter(({ id }) => id === authentication.apiToken.organizationId);
  };

  const me = (request: FastifyRequest, organizations: Organization[], activeId: string | null): Me => {
    const authentication = authenticated(request);
    const { user } = authentication;
    const browser = authentication.kind === 'browser' ? authentication.webSession : null;
    return {
      user,
      organizations,
      activeOrganizationSlug: organizations.find(({ id }) => id === activeId)?.slug ?? null,
      // A token needs none, and is never a platform administrator.
      csrfToken: browser ? csrfToken(keys, browser.id) : '',
      platformAdmin: browser !== null && isPlatformAdmin(deps.config, user.email),
    };
  };

  app.get('/me', async (request) => {
    const authentication = authenticated(request);
    const activeId =
      authentication.kind === 'browser'
        ? authentication.webSession.activeOrganizationId
        : authentication.apiToken.organizationId;
    return me(request, await organizationsOf(request), activeId);
  });

  app.get('/orgs', async (request) => {
    const items = await organizationsOf(request);
    return { items, nextCursor: null };
  });

  app.post('/me/active-org', async (request) => {
    const { organizationSlug } = parse(SetActiveOrganization, request.body);
    const webSession = signedIn(request);
    const organizations = await listUserOrganizations(db, webSession.user.id);
    const target = organizations.find(({ slug }) => slug === organizationSlug);
    const switched =
      target && (await setActiveOrganization(db, { webSessionId: webSession.id, organizationId: target.id }));
    if (!target || !switched) throw notFound('organization');
    await auditUserAction(db, clock, {
      organizationId: target.id,
      userId: webSession.user.id,
      action: 'organization.switch',
      target: { type: 'organization', id: target.id },
      detail: { from: webSession.activeOrganizationId },
    });
    return me(request, organizations, target.id);
  });
}
