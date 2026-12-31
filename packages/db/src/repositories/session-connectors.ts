import { pluginServersAllowed, resolveSettings } from '@yoke/domain';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { type Connector, notifyConnectorChange, toConnector } from './connectors.ts';
import { listSettingLayers } from './settings.ts';

export type GrantedConnector = Connector & { grantedAt: Date };

/**
 * What the session's agent may use now, disabled connectors included, by name: those that were chosen for
 * it, and those of its plugins, as long as the plugin is enabled, fits the session, is allowed by the
 * settings, and was given to the session by somebody who may use connectors. Of two with one name the
 * chosen one counts, since names begin the names of tools.
 */
export async function listSessionConnectors(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<GrantedConnector[]> {
  const chosen = await trx
    .selectFrom('session_connectors as g')
    .innerJoin('connectors as c', 'c.id', 'g.connector_id')
    .selectAll('c')
    .select('g.granted_at')
    .where('g.organization_id', '=', tenant.organizationId)
    .where('g.session_id', '=', sessionId)
    .where('c.removed_at', 'is', null)
    .execute();
  const ofPlugins = await trx
    .selectFrom('session_plugins as g')
    .innerJoin('sessions as s', 's.id', 'g.session_id')
    .innerJoin('plugins as p', 'p.id', 'g.plugin_id')
    .innerJoin('connectors as c', 'c.plugin_id', 'p.id')
    .selectAll('c')
    .select(['g.granted_at', 's.project_id as projectId', 's.owner_user_id as sessionOwnerId'])
    .where('g.organization_id', '=', tenant.organizationId)
    .where('g.session_id', '=', sessionId)
    .where('c.organization_id', '=', tenant.organizationId)
    .where('c.removed_at', 'is', null)
    .where('p.removed_at', 'is', null)
    .where('p.disabled_at', 'is', null)
    .where('g.without_connectors', '=', false)
    .where((eb) =>
      eb.and([
        eb.or([eb('p.owner_user_id', 'is', null), eb('p.owner_user_id', '=', eb.ref('s.owner_user_id'))]),
        eb.or([eb('p.project_id', 'is', null), eb('p.project_id', '=', eb.ref('s.project_id'))]),
      ]),
    )
    .orderBy('c.owner_user_id', (order) => order.asc().nullsLast())
    .orderBy('c.id')
    .execute();
  const byName = new Map<string, GrantedConnector>();
  const add = ({ granted_at, ...row }: (typeof chosen)[number]) => {
    if (!byName.has(row.name)) byName.set(row.name, { ...toConnector(row), grantedAt: granted_at });
  };
  chosen.forEach(add);
  const [first] = ofPlugins;
  if (first) {
    const whose = { projectId: first.projectId, userId: first.sessionOwnerId };
    const settings = resolveSettings(await listSettingLayers(trx, tenant, whose));
    ofPlugins
      .filter(({ owner_user_id }) => pluginServersAllowed(settings, { ownerUserId: owner_user_id }))
      .forEach(add);
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}

/**
 * Replaces the session's connectors. Lock the session, and check that its owner may use every one of
 * them and that no two have the same name.
 */
export async function setSessionConnectors(
  trx: Trx,
  ctx: TenantContext,
  input: { sessionId: string; connectors: Pick<Connector, 'id' | 'name'>[]; now: Date },
): Promise<{ granted: string[]; revoked: string[] }> {
  const before = await trx
    .selectFrom('session_connectors')
    .select('connector_id')
    .where('organization_id', '=', ctx.organizationId)
    .where('session_id', '=', input.sessionId)
    .execute();
  const had = new Set(before.map(({ connector_id }) => connector_id));
  const wanted = new Set(input.connectors.map(({ id }) => id));
  const revoked = [...had].filter((id) => !wanted.has(id));
  const added = input.connectors.filter(({ id }) => !had.has(id));
  if (revoked.length > 0) {
    await trx
      .deleteFrom('session_connectors')
      .where('organization_id', '=', ctx.organizationId)
      .where('session_id', '=', input.sessionId)
      .where('connector_id', 'in', revoked)
      .execute();
  }
  if (added.length > 0) {
    await trx
      .insertInto('session_connectors')
      .values(
        added.map(({ id, name }) => ({
          organization_id: ctx.organizationId,
          session_id: input.sessionId,
          connector_id: id,
          connector_name: name,
          granted_by: ctx.userId,
          granted_at: input.now,
        })),
      )
      .execute();
  }
  if (added.length + revoked.length > 0) await notifyConnectorChange(trx, ctx);
  return { granted: added.map(({ id }) => id), revoked };
}
