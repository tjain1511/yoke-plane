import {
  type ConnectorPlugin,
  type HarnessKind,
  NAMES_OF_HARNESSES,
  type RequiredByPlugin,
} from '@yoke/contracts';
import {
  type Connector,
  credentialHolder,
  getConnectorCredential,
  getSession,
  handOverConnector,
  listConnectorGrants,
  listConnectors,
  listPluginConnectors,
  listPluginsOwnedBy,
  listServerCandidates,
  listSessionConnectors,
  lockPlugin,
  removeConnector,
  setSessionConnectors,
  type TenantScope,
  type Trx,
} from '@yoke/db';
import { heirOf, leftOut, type Resolved } from '@yoke/domain';
import { appendUserAction } from './audit.ts';
import { type EndingGrant, takeGrants } from './connector-oauth.ts';
import type { ApiDependencies } from './dependencies.ts';
import { harnessViews } from './harness-connectors.ts';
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
 * What happens to the connectors of a plugin whose server it does not have any more, or has at another
 * address: a credential is for the address that somebody saw. One that another plugin of the same owner
 * needs goes on as that one's, and so do everybody's sign-ins to it. The others are removed. Without
 * `servers`, the plugin itself goes. Hold the plugin's lock.
 */
export async function removePluginConnectors(
  deps: Pick<ApiDependencies, 'secrets'>,
  call: Action,
  pluginId: string,
  servers?: readonly { name: string; url: string }[],
): Promise<EndingGrant[]> {
  const { trx, ctx, now } = call;
  const connectors = await listPluginConnectors(trx, ctx, pluginId);
  const gone = connectors.filter(
    ({ plugin, url }) => !servers?.some((server) => server.name === plugin?.server && server.url === url),
  );
  const removed: Connector[] = [];
  for (const connector of gone) {
    const { id, name, ownerUserId } = connector;
    const plugins = (await listPluginsOwnedBy(trx, ctx, ownerUserId)).filter(
      (plugin) => servers !== undefined || plugin.id !== pluginId,
    );
    const candidates = await listServerCandidates(trx, ctx, ownerUserId ?? ctx.userId);
    const to = heirOf(id, plugins, candidates);
    if (!to || !(await lockPlugin(trx, ctx, to.id))) {
      removed.push(connector);
      continue;
    }
    await handOverConnector(trx, ctx, { connectorId: id, to });
    const detail = { name, plugin: to.id, server: to.server, from: pluginId };
    const target = { type: 'connector', id };
    await appendUserAction(trx, { ...ctx, action: 'connector.hand_over', target, detail }, now);
  }
  return removeConnectors(deps, call, removed);
}

/** The answer to somebody who wants to take away what a plugin needs. */
export function requiredByPlugins(
  { id, name }: Pick<Connector, 'id' | 'name'>,
  plugins: readonly Pick<ConnectorPlugin, 'id' | 'name'>[],
): ApiError {
  const [first, ...others] = [...new Map(plugins.map((plugin) => [plugin.id, plugin])).values()];
  const names = [first, ...others].map((plugin) => `"${plugin?.name ?? ''}"`).join(', ');
  const details: RequiredByPlugin = {
    reason: 'required_by_plugin',
    connector: { id, name },
    plugins: plugins.map((plugin) => ({ id: plugin.id, name: plugin.name })),
  };
  return new ApiError(
    'conflict',
    others.length > 0
      ? `the plugins ${names} need the connector "${name}"; remove the plugins instead`
      : `the plugin ${names} needs the connector "${name}"; remove the plugin instead`,
    { details },
  );
}

/** Whether calls for this person would be refused because nobody signed in. */
export async function lacksCredential(
  trx: Trx,
  tenant: TenantScope,
  connector: Connector,
  {
    userId,
    harness,
  }: {
    userId: string;
    /** Of the session. A sign-in for another one would not help it. Null: any. */
    harness: HarnessKind | null;
  },
): Promise<boolean> {
  if (connector.auth === 'none') return false;
  const signIns = await harnessViews(trx, tenant, connector, userId);
  if (signIns) {
    return harness === null
      ? signIns.every(({ status }) => status !== 'signed_in')
      : signIns.some((one) => one.harness === harness && one.status !== 'signed_in');
  }
  const holder = credentialHolder(connector, userId);
  const stored = await getConnectorCredential(trx, tenant, { connectorId: connector.id, holder });
  return !stored || stored.signInRequired;
}

/** A name that a connector can have, like the one that is wanted. */
export function freeName(wanted: string, taken: ReadonlySet<string>): string {
  const base = wanted
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 20)
    .replace(/^-+|-+$/g, '');
  const isFree = (name: string) => name !== '' && !taken.has(name) && !NAMES_OF_HARNESSES.includes(name);
  if (isFree(base)) return base;
  for (let count = 2; ; count++) {
    const name = `${base || 'server'}-${String(count)}`;
    if (isFree(name)) return name;
  }
}

/**
 * Gives a session exactly these connectors, next to those that its plugins need. The caller owns the
 * session, whose row is locked or new. Each connector is one the caller may use: another user's personal one
 * looks like none. What a plugin needs cannot be left out, and naming it does not make it chosen.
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
  const held = await listSessionConnectors(trx, ctx, sessionId);
  const missing = leftOut(held, connectorIds);
  if (missing) throw requiredByPlugins(missing, missing.requiredBy);
  const kept = new Map(held.map((connector) => [connector.id, connector]));
  /** By name, which connector has it and for which plugin. */
  const names = new Map<string, string | undefined>();
  for (const { name, chosen, requiredBy } of held) if (!chosen) names.set(name, requiredBy[0]?.name);
  const personal = (await loadSettings(trx, ctx, config))['connector.allowPersonal'];
  const connectors = connectorIds.flatMap((id) => {
    const had = kept.get(id);
    if (had && !had.chosen) return [];
    const connector = usable.get(id);
    if (!connector) throw notFound('connector');
    if (connector.plugin && !had) throw comesWithPlugin(connector.plugin.name);
    if (connector.disabledAt && !had) {
      throw new ApiError('connector_not_allowed', `the connector "${connector.name}" is disabled`);
    }
    if (connector.ownerUserId !== null && !personal.value && !had) throw personalConnectorRefused(personal);
    if (connector.harnesses && session && !connector.harnesses.includes(session.harness) && !had) {
      throw new ApiError(
        'connector_not_allowed',
        `the connector "${connector.name}" is not for the harness of this session`,
      );
    }
    if (names.has(connector.name)) {
      const plugin = names.get(connector.name);
      throw new ApiError(
        'conflict',
        plugin === undefined
          ? `a session cannot have two connectors with the name "${connector.name}"`
          : `the plugin "${plugin}" needs another connector with the name "${connector.name}"`,
      );
    }
    names.set(connector.name, undefined);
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
