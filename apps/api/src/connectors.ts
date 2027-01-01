import {
  type Connector,
  getSession,
  listConnectorGrants,
  listConnectors,
  listPluginConnectors,
  listSessionConnectors,
  removeConnector,
  setSessionConnectors,
} from '@yoke/db';
import type { Resolved } from '@yoke/domain';
import { appendUserAction } from './audit.ts';
import { type EndingGrant, takeGrants } from './connector-oauth.ts';
import type { ApiDependencies } from './dependencies.ts';
import { ApiError, notFound } from './http/errors.ts';
import { type Action, requirePermission } from './http/tenant.ts';
import { loadSettings, refusedBy, type SettingsConfig } from './settings.ts';

export const personalConnectorRefused = (setting: Resolved): ApiError =>
  refusedBy(
    'not_allowed_by_policy',
    'personal connectors are turned off here',
    'connector.allowPersonal',
    setting,
  );

export const comesWithPlugin = (plugin: string): ApiError =>
  new ApiError(
    'connector_not_allowed',
    `the connector comes with the plugin "${plugin}"; choose the plugin instead`,
  );

/**
 * Takes connectors away from everybody and deletes all credentials for them. End the sign-ins that it
 * returns once the transaction is over.
 */
export async function removeConnectors(
  { secrets }: Pick<ApiDependencies, 'secrets'>,
  { trx, ctx, now }: Action,
  connectors: readonly Pick<Connector, 'id' | 'name' | 'plugin'>[],
): Promise<EndingGrant[]> {
  const ending: EndingGrant[] = [];
  for (const { id: connectorId, name, plugin } of connectors) {
    const signIns = await listConnectorGrants(trx, ctx, { connectorId });
    ending.push(...(await takeGrants({ secrets }, trx, ctx, signIns)));
    const orphaned = await removeConnector(trx, ctx, { connectorId, now });
    for (const secretId of orphaned) await secrets.revoke(trx, ctx, secretId);
    const detail = { name, credentials: orphaned.length, ...(plugin && { plugin: plugin.id }) };
    const target = { type: 'connector' as const, id: connectorId };
    await appendUserAction(trx, { ...ctx, action: 'connector.remove', target, detail }, now);
  }
  return ending;
}

/**
 * Removes the connectors of a plugin whose server it does not have any more, or has at another address: a
 * credential is for the address that somebody saw. Without `servers`: all of them. Hold the plugin's lock.
 */
export async function removePluginConnectors(
  deps: Pick<ApiDependencies, 'secrets'>,
  call: Action,
  pluginId: string,
  servers: readonly { name: string; url: string }[] = [],
): Promise<EndingGrant[]> {
  const connectors = await listPluginConnectors(call.trx, call.ctx, pluginId);
  const gone = connectors.filter(
    ({ plugin, url }) => !servers.some((server) => server.name === plugin?.server && server.url === url),
  );
  return removeConnectors(deps, call, gone);
}

/**
 * Gives a session exactly these connectors. The caller owns the session, whose row is locked or new.
 * Each connector is one the caller may use: another user's personal one looks like none. Those of plugins
 * come and go with the plugin, so they cannot be chosen, and naming one that the session has changes nothing.
 */
export async function grantConnectors(
  call: Action,
  config: SettingsConfig,
  sessionId: string,
  connectorIds: readonly string[],
): Promise<void> {
  const { trx, ctx, now } = call;
  requirePermission(call, 'connector.use', { type: 'session', id: sessionId });
  const usable = new Map((await listConnectors(trx, ctx)).map((connector) => [connector.id, connector]));
  const session = await getSession(trx, ctx, sessionId);
  const kept = new Set((await listSessionConnectors(trx, ctx, sessionId)).map(({ id }) => id));
  const names = new Set<string>();
  const personal = (await loadSettings(trx, ctx, config))['connector.allowPersonal'];
  const connectors = connectorIds.flatMap((id) => {
    const connector = usable.get(id);
    if (!connector) throw notFound('connector');
    if (connector.plugin) {
      if (kept.has(id)) return [];
      throw comesWithPlugin(connector.plugin.name);
    }
    if (connector.disabledAt && !kept.has(id)) {
      throw new ApiError('connector_not_allowed', `the connector "${connector.name}" is disabled`);
    }
    if (connector.ownerUserId !== null && !personal.value && !kept.has(id)) {
      throw personalConnectorRefused(personal);
    }
    if (connector.harnesses && session && !connector.harnesses.includes(session.harness) && !kept.has(id)) {
      throw new ApiError(
        'connector_not_allowed',
        `the connector "${connector.name}" is not for the harness of this session`,
      );
    }
    if (names.has(connector.name)) {
      throw new ApiError(
        'conflict',
        `a session cannot have two connectors with the name "${connector.name}"`,
      );
    }
    names.add(connector.name);
    return [connector];
  });
  const { granted, revoked } = await setSessionConnectors(trx, ctx, { sessionId, connectors, now });
  if (granted.length + revoked.length === 0) return;
  await appendUserAction(
    trx,
    {
      ...ctx,
      action: 'session.connectors',
      target: { type: 'session', id: sessionId },
      detail: { granted, revoked },
    },
    now,
  );
}
