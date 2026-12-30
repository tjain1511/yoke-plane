import { CreateProject, Id } from '@yoke/contracts';
import { createProject, getProject, listProjects } from '@yoke/db';
import { reachesProject } from '@yoke/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { requirePermission, type TenantRoutes } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';

const ProjectParams = z.object({ projectId: Id });

export function registerProjectRoutes(app: FastifyInstance, tenant: TenantRoutes): void {
  app.get(
    '/projects',
    tenant(async (call) => {
      requirePermission(call, 'project.read');
      const projects = await listProjects(call.trx, call.ctx);
      return { items: projects.filter(({ id }) => reachesProject(call.ctx, id)), nextCursor: null };
    }),
  );

  app.post(
    '/projects',
    tenant(async (call) => {
      requirePermission(call, 'project.manage');
      const input = parse(CreateProject, call.request.body);
      const project = await createProject(call.trx, call.ctx, input);
      if (!project.ok) throw new ApiError('conflict', 'a project with this slug already exists');
      await appendUserAction(
        call.trx,
        {
          ...call.ctx,
          action: 'project.create',
          target: { type: 'project', id: project.value.id },
          detail: { slug: project.value.slug },
        },
        call.now,
      );
      call.reply.code(201);
      return project.value;
    }),
  );

  app.get(
    '/projects/:projectId',
    tenant(async (call) => {
      requirePermission(call, 'project.read');
      const { projectId } = parse(ProjectParams, call.request.params);
      const project = await getProject(call.trx, call.ctx, projectId);
      if (!project || !reachesProject(call.ctx, projectId)) throw notFound('project');
      return project;
    }),
  );
}
