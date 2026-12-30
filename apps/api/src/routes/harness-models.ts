import { HarnessModelsQuery } from '@yoke/contracts';
import { getProject } from '@yoke/db';
import { reachesProject } from '@yoke/domain';
import { registeredHarnessKinds } from '@yoke/harness-adapters';
import type { FastifyInstance } from 'fastify';
import type { ApiConfig } from '../config.ts';
import { notFound } from '../http/errors.ts';
import { requirePermission, type TenantRoutes } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { loadSettings } from '../settings.ts';
import { viewHarness } from '../turn-choice.ts';

/** The models and permission modes that the caller may choose from, for every harness that is enabled there. */
export function registerHarnessModelRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  config: ApiConfig,
): void {
  app.get(
    '/harness-models',
    tenant(async (call) => {
      requirePermission(call, 'project.read');
      const { trx, ctx } = call;
      const { projectId } = parse(HarnessModelsQuery, call.request.query);
      if (projectId !== undefined) {
        const project = reachesProject(ctx, projectId) && (await getProject(trx, ctx, projectId));
        if (!project) throw notFound('project');
      }
      const settings = await loadSettings(trx, ctx, config, { projectId, userId: ctx.userId });
      const enabled = settings['harness.enabled'].value;
      const items = registeredHarnessKinds()
        .filter((kind) => enabled.includes(kind))
        .map((kind) => viewHarness(settings, kind));
      return { items, nextCursor: null };
    }),
  );
}
