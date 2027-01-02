import {
  MAX_SESSION_PLUGINS,
  type PluginServerView,
  type PluginSupportByHarness,
  type PluginView,
  type Session,
  type SessionPluginView,
  type TurnPlugin,
} from '@yoke/contracts';
import {
  getSession,
  giveTurnPlugins,
  type GrantedPlugin,
  listSessionConnectors,
  listSessionPlugins,
  listPlugins,
  type RuntimeBinding,
  setSessionPlugins,
  type Plugin,
  type Trx,
} from '@yoke/db';
import {
  allows,
  canManagePlugin,
  canSeePlugin,
  PLUGIN_DENIALS,
  pluginAllowed,
  pluginFits,
  pluginServersDenied,
  repeatedSkillName,
  type ResolvedSettings,
  skillScope,
  type Availability,
} from '@yoke/domain';
import { getHarnessAdapter, registeredHarnessKinds } from '@yoke/harness-adapters';
import { appendUserAction } from './audit.ts';
import { packagesForTurn, together } from './availability.ts';
import { ApiError, notFound } from './http/errors.ts';
import { type Action, requirePermission } from './http/tenant.ts';
import { catalogueServers, serversRefused, sessionServers } from './plugin-servers.ts';
import { refusedBy, type SettingsConfig } from './settings.ts';

/** The answer to somebody who wants what a setting does not allow. */
export const pluginRefused = (settings: ResolvedSettings, key: keyof typeof PLUGIN_DENIALS): ApiError =>
  refusedBy('not_allowed_by_policy', PLUGIN_DENIALS[key], key, settings[key]);

const pluginView = (
  { ctx }: Pick<Action, 'ctx'>,
  plugin: Plugin,
  servers: PluginServerView[],
): PluginView => ({
  id: plugin.id,
  name: plugin.name,
  scope: skillScope(plugin),
  projectId: plugin.projectId,
  status: plugin.disabledAt ? 'disabled' : 'active',
  onByDefault: plugin.onByDefault,
  version: plugin.version,
  origin: plugin.origin,
  contents: plugin.contents,
  fileCount: plugin.fileCount,
  bytes: plugin.bytes,
  manageable: canManagePlugin(ctx, plugin),
  servers,
  createdAt: plugin.createdAt.toISOString(),
  updatedAt: plugin.updatedAt.toISOString(),
});

/** As the caller sees them, with what their servers need. */
export async function pluginViews(
  call: Pick<Action, 'trx' | 'ctx'>,
  config: SettingsConfig,
  plugins: readonly Plugin[],
): Promise<PluginView[]> {
  const servers = await catalogueServers(call, config, plugins);
  return plugins.map((plugin) => pluginView(call, plugin, servers.get(plugin.id) ?? []));
}

const sessionPluginView = (plugin: GrantedPlugin, servers: PluginServerView[]): SessionPluginView => ({
  id: plugin.id,
  name: plugin.name,
  scope: skillScope(plugin),
  status: plugin.disabledAt ? 'disabled' : 'active',
  version: plugin.version,
  contents: plugin.contents,
  grantedAt: plugin.grantedAt.toISOString(),
  withoutConnectors: plugin.withoutConnectors,
  servers,
});

export async function sessionPluginViews(
  call: Action,
  config: SettingsConfig,
  session: Session,
): Promise<SessionPluginView[]> {
  const plugins = await listSessionPlugins(call.trx, call.ctx, session.id);
  const servers = await sessionServers(call, config, session, plugins);
  return plugins.map((plugin) => sessionPluginView(plugin, servers.get(plugin.id) ?? []));
}

/** What each harness makes of plugins. */
export const pluginSupport = (): PluginSupportByHarness =>
  Object.fromEntries(
    registeredHarnessKinds().map((kind) => [kind, getHarnessAdapter(kind).capabilities().plugins]),
  );

interface SessionOf {
  id: string;
  ownerUserId: string;
  projectId: string;
}

/**
 * Gives a session exactly these plugins. The caller owns the session, whose row is locked or new. Another
 * user's personal plugin looks like none, and so does one of another project.
 */
export async function grantPlugins(
  call: Action,
  settings: ResolvedSettings,
  session: SessionOf,
  pluginIds: readonly string[],
): Promise<void> {
  const { trx, ctx } = call;
  requirePermission(call, 'plugin.use', { type: 'session', id: session.id });
  const usable = new Map((await listPlugins(trx, ctx)).map((plugin) => [plugin.id, plugin]));
  const kept = new Set((await listSessionPlugins(trx, ctx, session.id)).map(({ id }) => id));
  const plugins = pluginIds.map((id) => {
    const plugin = usable.get(id);
    if (!plugin || !canSeePlugin(ctx, plugin) || !pluginFits(plugin, session)) throw notFound('plugin');
    if (plugin.disabledAt && !kept.has(id)) {
      throw new ApiError('not_allowed_by_policy', `the plugin "${plugin.name}" is disabled`);
    }
    if (!pluginAllowed(settings, plugin) && !kept.has(id)) {
      throw pluginRefused(
        settings,
        settings['plugin.enabled'].value ? 'plugin.allowPersonal' : 'plugin.enabled',
      );
    }
    if (pluginServersDenied(settings, plugin.contents) && !kept.has(id)) throw serversRefused(settings);
    return plugin;
  });
  const twice = repeatedSkillName(plugins);
  if (twice !== undefined) {
    throw new ApiError('conflict', `a session cannot have two plugins with the name "${twice}"`);
  }
  // With such a plugin the agent can call other systems, which is a right of its own.
  const reaches = ({ id, contents }: Plugin) => !kept.has(id) && contents.remoteServers.length > 0;
  if (plugins.some(reaches)) requirePermission(call, 'connector.use', { type: 'session', id: session.id });
  await setAndAudit(call, session, plugins);
}

/**
 * Gives a new session what is on by default. Of two with one name the more specific one is taken: the
 * person's own, then the project's. Nobody chose these, so what does not fit is left out, and so are their
 * connectors when the caller may not use any.
 */
export async function grantDefaultPlugins(
  call: Action,
  settings: ResolvedSettings,
  session: SessionOf,
): Promise<void> {
  const { trx, ctx } = call;
  const byName = new Map<string, Plugin>();
  const specific = { personal: 2, project: 1, organization: 0 };
  for (const plugin of await listPlugins(trx, ctx, { projectId: session.projectId })) {
    if (!plugin.onByDefault || plugin.disabledAt || !canSeePlugin(ctx, plugin)) continue;
    if (!pluginAllowed(settings, plugin) || pluginServersDenied(settings, plugin.contents)) continue;
    const other = byName.get(plugin.name);
    if (!other || specific[skillScope(plugin)] > specific[skillScope(other)]) byName.set(plugin.name, plugin);
  }
  await setAndAudit(call, session, [...byName.values()].slice(0, MAX_SESSION_PLUGINS));
}

async function setAndAudit(
  { trx, ctx, now }: Action,
  { id: sessionId }: SessionOf,
  plugins: readonly Plugin[],
): Promise<void> {
  // Also when the plugin has none yet: somebody may add one while the session runs.
  const withoutConnectors = !allows(ctx, 'connector.use');
  const connectorsOf = async () => (await listSessionConnectors(trx, ctx, sessionId)).map(({ id }) => id);
  const before = await connectorsOf();
  const { granted, revoked } = await setSessionPlugins(trx, ctx, {
    ...{ sessionId, plugins, withoutConnectors, now },
  });
  if (granted.length + revoked.length === 0) return;
  // They come and go with the plugins.
  const after = await connectorsOf();
  const connectors = {
    granted: after.filter((id) => !before.includes(id)),
    revoked: before.filter((id) => !after.includes(id)),
  };
  await appendUserAction(
    trx,
    {
      ...ctx,
      action: 'session.plugins',
      target: { type: 'session', id: sessionId },
      detail: {
        ...{ granted, revoked },
        ...(connectors.granted.length + connectors.revoked.length > 0 && { connectors }),
        ...(granted.length > 0 && withoutConnectors && { withoutConnectors }),
      },
    },
    now,
  );
}

/**
 * The plugins that a turn gets: those of its session as they are now, without what was disabled or is not
 * allowed any more, which `found` names.
 */
export async function pluginsForTurn(
  trx: Trx,
  binding: RuntimeBinding,
  settings: ResolvedSettings,
  { sessionId, turnId }: { sessionId: string; turnId: string },
): Promise<{ plugins: TurnPlugin[]; found: Required<Availability> }> {
  const session = await getSession(trx, binding, sessionId);
  if (!session) return { plugins: [], found: together() };
  const held = await listSessionPlugins(trx, binding, sessionId);
  const plugins = held.filter(
    (plugin) => !plugin.disabledAt && pluginFits(plugin, session) && pluginAllowed(settings, plugin),
  );
  const refused = held.filter((plugin) => !plugins.includes(plugin));
  const found = await packagesForTurn(trx, binding, 'plugin', { sessionId, given: plugins, refused });
  const given = await giveTurnPlugins(trx, binding, { sessionId, turnId, plugins });
  const hooks = settings['plugin.allowHooks'].value;
  const servers = settings['plugin.allowServers'].value;
  return { plugins: given.map((plugin) => ({ ...plugin, hooks, servers })), found };
}
