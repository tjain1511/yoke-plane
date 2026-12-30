import { PageQuery } from '@yoke/contracts';
import { listAudit } from '@yoke/db';
import type { FastifyInstance } from 'fastify';
import { requirePermission, type TenantRoutes } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';

export function registerAuditRoutes(app: FastifyInstance, tenant: TenantRoutes): void {
  app.get(
    '/audit',
    tenant((call) => {
      requirePermission(call, 'audit.read');
      const { cursor, limit } = parse(PageQuery, call.request.query);
      return listAudit(call.trx, call.ctx, { limit, ...(cursor !== undefined && { cursor }) });
    }),
  );
}
