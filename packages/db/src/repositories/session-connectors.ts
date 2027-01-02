import type { ConnectorPlugin } from '@yoke/contracts';
import {
  connectorsForPlugins,
  pluginFits,
  pluginServersAllowed,
  requiredBy,
  resolveSettings,
  type ServerCandidate,
  type ServerNeed,
} from '@yoke/domain';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { type Connector, notifyConnectorChange, toConnector } from './connectors.ts';
import { type GrantedPlugin, listSessionPlugins } from './plugins.ts';
import { listSettingLayers } from './settings.ts';

export type GrantedConnector = Connector & {
  grantedAt: Date;
  /** Somebody chose it for the session, so it stays when a plugin that needs it goes. */
  chosen: boolean;
  /** The plugins of the session that need it. */
  requiredBy: ConnectorPlugin[];
};

/** Connectors with an address that could serve the plugins of this person. */
export async function listServerCandidates(
  trx: Trx,
  tenant: TenantScope,
  userId: string,
): Promise<ServerCandidate[]> {
  const rows = await trx
    .selectFrom('connectors as c')
    .leftJoin('plugins as p', 'p.id', 'c.plugin_id')
    .select([
      ...(['c.id', 'c.name', 'c.owner_user_id as ownerUserId', 'c.url', 'c.harnesses'] as const),
      ...(['c.disabled_at as disabledAt', 'p.project_id as pluginProjectId'] as const),
      ...(['c.plugin_id', 'c.plugin_name', 'c.plugin_server'] as const),
    ])
    .where('c.organization_id', '=', tenant.organizationId)
    .where('c.removed_at', 'is', null)
    .where('c.transport', '=', 'http')
    .where((eb) => eb.or([eb('c.owner_user_id', 'is', null), eb('c.owner_user_id', '=', userId)]))
    .execute();
  return rows.flatMap(({ url, plugin_id: id, plugin_name: name, plugin_server: server, ...row }) => {
    const plugin = id === null || name === null || server === null ? null : { id, name, server };
    return url === null ? [] : [{ ...row, url, plugin }];
  });
}

/** What the session's agent may use now, and what the servers of its plugins use of it. */
export interface SessionServers {
  /** By name, disabled ones included. */
  connectors: GrantedConnector[];
  /** For the plugins that bring their servers to the session now. */
  needs: ServerNeed<GrantedPlugin>[];
}

/**
 * The connectors that were chosen for a session, and those that its plugins need, as long as the plugin is
 * enabled, fits the session, is allowed by the settings, and was given to the session by somebody who may use
 * connectors. Nothing of the second kind is stored: a plugin brings them and takes them along in one step,
 * and one that two plugins need stays until the last of them is gone.
 */
export async function getSessionServers(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<SessionServers> {
  const rows = await trx
    .selectFrom('session_connectors as g')
    .innerJoin('connectors as c', 'c.id', 'g.connector_id')
    .selectAll('c')
    .select('g.granted_at')
    .where('g.organization_id', '=', tenant.organizationId)
    .where('g.session_id', '=', sessionId)
    .where('c.removed_at', 'is', null)
    .execute();
  const chosen = rows.map(({ granted_at: grantedAt, ...row }) => ({ ...toConnector(row), grantedAt }));
  const needs = await needsOf(trx, tenant, sessionId, chosen);
  const by = requiredBy(needs);
  const granted = new Map<string, GrantedConnector>(
    chosen.map((one) => [one.id, { ...one, chosen: true, requiredBy: by.get(one.id) ?? [] }]),
  );
  const brought = [...by.keys()].filter((id) => !granted.has(id));
  if (brought.length > 0) {
    const grantedAt = new Map(needs.map(({ plugin, connector }) => [connector?.id, plugin.grantedAt]));
    const added = await trx
      .selectFrom('connectors')
      .selectAll()
      .where('organization_id', '=', tenant.organizationId)
      .where('id', 'in', brought)
      .where('removed_at', 'is', null)
      .execute();
    for (const row of added) {
      const { id, created_at: createdAt } = row;
      granted.set(id, {
        ...toConnector(row),
        ...{ grantedAt: grantedAt.get(id) ?? createdAt, chosen: false, requiredBy: by.get(id) ?? [] },
      });
    }
  }
  return { connectors: [...granted.values()].sort((a, b) => (a.name < b.name ? -1 : 1)), needs };
}

async function needsOf(trx: Trx, tenant: TenantScope, sessionId: string, chosen: readonly Connector[]) {
  const plugins = (await listSessionPlugins(trx, tenant, sessionId)).filter(
    ({ contents, disabledAt, withoutConnectors }) =>
      contents.remoteServers.length > 0 && !disabledAt && !withoutConnectors,
  );
  if (plugins.length === 0) return [];
  const session = await trx
    .selectFrom('sessions')
    .select(['project_id as projectId', 'owner_user_id as ownerUserId', 'harness'])
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .executeTakeFirst();
  if (!session) return [];
  const { projectId, ownerUserId: userId, harness } = session;
  const settings = resolveSettings(await listSettingLayers(trx, tenant, { projectId, userId }));
  const working = plugins
    .filter((plugin) => pluginFits(plugin, session) && pluginServersAllowed(settings, plugin))
    // The person's own first, as for connectors with one name.
    .sort((a, b) => Number(a.ownerUserId === null) - Number(b.ownerUserId === null));
  return connectorsForPlugins(working, await listServerCandidates(trx, tenant, userId), {
    ...{ chosen, harness, allowPersonal: settings['connector.allowPersonal'].value },
  });
}

/** See `getSessionServers`. */
export const listSessionConnectors = async (
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<GrantedConnector[]> => (await getSessionServers(trx, tenant, sessionId)).connectors;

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
