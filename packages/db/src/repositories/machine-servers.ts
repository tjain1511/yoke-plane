import type { MachineServer } from '@yoke/contracts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { storableText } from '../values.ts';

/** What the conversation of a session has heard last about the MCP servers on its machines. */
export async function getLastMachineServers(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<MachineServer[]> {
  const row = await trx
    .selectFrom('session_vms')
    .select('mcp_servers as servers')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('mcp_servers', 'is not', null)
    .orderBy('generation', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.servers ?? [];
}

/** The digests of the servers of repositories that the owner of the session agreed to. */
export async function listRepositoryServers(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<string[]> {
  const rows = await trx
    .selectFrom('session_repository_servers')
    .select('digest')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .orderBy('enabled_at', 'desc')
    .orderBy('digest')
    .limit(500)
    .execute();
  return rows.map(({ digest }) => digest);
}

/** The acting user agrees to these servers, exactly as they are. */
export async function enableRepositoryServers(
  trx: Trx,
  ctx: TenantContext,
  {
    sessionId,
    servers,
    now,
  }: { sessionId: string; servers: Pick<MachineServer, 'digest' | 'name'>[]; now: Date },
): Promise<void> {
  if (servers.length === 0) return;
  await trx
    .insertInto('session_repository_servers')
    .values(
      servers.map(({ digest, name }) => ({
        organization_id: ctx.organizationId,
        session_id: sessionId,
        digest,
        name: storableText(name),
        enabled_by: ctx.userId,
        enabled_at: now,
      })),
    )
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}

export async function disableRepositoryServers(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, digests }: { sessionId: string; digests: readonly string[] },
): Promise<string[]> {
  const rows = await trx
    .deleteFrom('session_repository_servers')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('digest', 'in', digests)
    .returning('name')
    .execute();
  return rows.map(({ name }) => name);
}
