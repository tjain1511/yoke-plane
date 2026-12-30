import { type SessionDefaults, SessionDefaultsQuery } from '@yoke/contracts';
import { getProject, listProviderProfiles } from '@yoke/db';
import type { FastifyInstance } from 'fastify';
import type { ApiConfig } from '../config.ts';
import { requirePermission, type TenantRoutes } from '../http/tenant.ts';
import { notFound } from '../http/errors.ts';
import { parse } from '../http/validation.ts';
import { providerDefaults } from '../session-start.ts';
import { loadSettings, sessionSettings } from '../settings.ts';

/** The limits and the provider a session created now would get, for people to see before they create it. */
export function registerSessionDefaultRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  config: ApiConfig,
): void {
  app.get(
    '/session-defaults',
    tenant(async (call): Promise<SessionDefaults> => {
      requirePermission(call, 'settings.read');
      const { trx, ctx } = call;
      const { projectId } = parse(SessionDefaultsQuery, call.request.query);
      if (projectId !== undefined && !(await getProject(trx, ctx, projectId))) throw notFound('project');
      const settings = await loadSettings(trx, ctx, config, { projectId, userId: ctx.userId });
      const profiles = await listProviderProfiles(trx, ctx);
      return {
        ...sessionSettings(settings),
        provider: providerDefaults(config, settings, profiles, projectId),
      };
    }),
  );
}
