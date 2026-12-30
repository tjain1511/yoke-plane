import type { CreateProject, Project } from '@yoke/contracts';
import { err, ok, type Result } from '@yoke/domain';
import type { Selectable } from 'kysely';
import type { Database } from '../schema.ts';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId } from '../values.ts';

const toProject = (row: Selectable<Database['projects']>): Project => ({
  id: row.id,
  slug: row.slug,
  name: row.name,
  createdAt: row.created_at.toISOString(),
});

export async function listProjects(trx: Trx, tenant: TenantScope): Promise<Project[]> {
  const rows = await trx
    .selectFrom('projects')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .orderBy('slug')
    .execute();
  return rows.map(toProject);
}

export async function getProject(
  trx: Trx,
  tenant: TenantScope,
  projectId: string,
): Promise<Project | undefined> {
  const row = await trx
    .selectFrom('projects')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', projectId)
    .executeTakeFirst();
  return row && toProject(row);
}

export async function createProject(
  trx: Trx,
  tenant: TenantScope,
  input: CreateProject,
): Promise<Result<Project, 'slug_taken'>> {
  const row = await trx
    .insertInto('projects')
    .values({ id: newId(), organization_id: tenant.organizationId, slug: input.slug, name: input.name })
    .onConflict((conflict) => conflict.columns(['organization_id', 'slug']).doNothing())
    .returningAll()
    .executeTakeFirst();
  return row ? ok(toProject(row)) : err('slug_taken');
}
