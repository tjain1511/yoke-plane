import {
  type ConnectorAddressKind,
  type ConnectorAuth,
  type ConnectorPlugin,
  type ConnectorPolicy,
  hasPlaceholder,
  type HarnessKind,
  type PluginContents,
  type PluginRemoteServer,
  type PluginServerState,
} from '@yoke/contracts';
import type { PluginOwner } from './plugins.ts';

/** A plugin as far as it needs servers. */
export type NeedingPlugin = PluginOwner & {
  id: string;
  name: string;
  contents: Pick<PluginContents, 'remoteServers'>;
};

/** A connector with an address that could serve a plugin. */
export interface ServerCandidate {
  id: string;
  name: string;
  /** Null when everybody in the organization may use it. */
  ownerUserId: string | null;
  url: string;
  harnesses: readonly HarnessKind[] | null;
  disabledAt: Date | null;
  /** Set when it was made for a plugin. */
  plugin: ConnectorPlugin | null;
  /** The project of that plugin. */
  pluginProjectId: string | null;
}

/** What a server of a plugin uses, or why it has nothing. */
export interface ServerNeed<Plugin extends NeedingPlugin = NeedingPlugin> {
  plugin: Plugin;
  server: PluginRemoteServer;
  connector: ServerCandidate | null;
  problem: Extract<PluginServerState, 'missing' | 'name_taken' | 'unsupported'> | null;
}

/** One form of an address: the case of a host and a default port do not make another one. */
function addressOf(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}
export const isSameAddress = (a: string, b: string): boolean => addressOf(a) === addressOf(b);

interface Circumstances {
  /** Those that somebody chose for the session. Empty in the catalogue. */
  chosen: readonly { id: string; name: string }[];
  /** Null in the catalogue, where no harness is known yet. */
  harness: HarnessKind | null;
  /** The setting `connector.allowPersonal`. */
  allowPersonal: boolean;
}

/** Whether a plugin may use the connector at all. What is chosen for a session already is not asked. */
function mayServe(
  plugin: NeedingPlugin,
  { ownerUserId, plugin: of, pluginProjectId }: ServerCandidate,
  allowPersonal: boolean,
): boolean {
  if (of?.id === plugin.id) return true;
  // A shared plugin never stands on what only one person has, since others would find it missing. What
  // somebody chose for the session counts all the same.
  if (ownerUserId !== null && (ownerUserId !== plugin.ownerUserId || !allowPersonal)) return false;
  if (of === null) return true;
  // One of a project's plugin is for the sessions of the project, and with it the credential it may share.
  return pluginProjectId === null || (plugin.ownerUserId === null && pluginProjectId === plugin.projectId);
}

/**
 * Which connector each server of these plugins uses. One that was chosen for the session comes first, then
 * the plugin's own, then those of the organization, then personal ones. Names begin the names of tools, so a
 * connector whose name another one in the session has is no use: a chosen one always keeps its name.
 */
export function connectorsForPlugins<Plugin extends NeedingPlugin>(
  plugins: readonly Plugin[],
  candidates: readonly ServerCandidate[],
  { chosen, harness, allowPersonal }: Circumstances,
): ServerNeed<Plugin>[] {
  const holders = new Map(chosen.map(({ id, name }) => [name, id]));
  const isChosen = new Set(chosen.map(({ id }) => id));
  const rank = (plugin: NeedingPlugin, candidate: ServerCandidate): number =>
    isChosen.has(candidate.id)
      ? 0
      : candidate.plugin?.id === plugin.id
        ? 1
        : candidate.ownerUserId === null
          ? 2
          : 3;
  return plugins.flatMap((plugin) =>
    plugin.contents.remoteServers.map((server): ServerNeed<Plugin> => {
      if (hasPlaceholder(server)) return { plugin, server, connector: null, problem: 'unsupported' };
      const fitting = candidates
        .filter(({ url }) => isSameAddress(url, server.url))
        .filter(({ plugin: of }) => of?.id !== plugin.id || of.server === server.name)
        .filter(({ harnesses }) => harnesses === null || (harness !== null && harnesses.includes(harness)))
        .filter((one) => isChosen.has(one.id) || mayServe(plugin, one, allowPersonal))
        .sort(
          (a, b) =>
            Number(a.disabledAt !== null) - Number(b.disabledAt !== null) ||
            rank(plugin, a) - rank(plugin, b) ||
            (a.id < b.id ? -1 : 1),
        );
      const connector = fitting.find(({ id, name }) => (holders.get(name) ?? id) === id);
      if (!connector) {
        return { plugin, server, connector: null, problem: fitting[0] ? 'name_taken' : 'missing' };
      }
      holders.set(connector.name, connector.id);
      return { plugin, server, connector, problem: null };
    }),
  );
}

/** By connector, the plugins that need it. While there is one, nobody can take the connector away. */
export function requiredBy(needs: readonly ServerNeed[]): Map<string, ConnectorPlugin[]> {
  const found = new Map<string, ConnectorPlugin[]>();
  for (const { connector, plugin, server } of needs) {
    if (!connector) continue;
    const held = found.get(connector.id) ?? [];
    found.set(connector.id, [...held, { id: plugin.id, name: plugin.name, server: server.name }]);
  }
  return found;
}

/**
 * Which plugin goes on with a connector whose own plugin does not need it any more: one with the same address
 * that has nothing else for it. `plugins` are those of the connector's owner. What a project's plugin has
 * never leaves the project.
 */
export function heirOf(
  connectorId: string,
  plugins: readonly NeedingPlugin[],
  candidates: readonly ServerCandidate[],
): ConnectorPlugin | undefined {
  const connector = candidates.find(({ id }) => id === connectorId);
  if (!connector) return undefined;
  const { url, ownerUserId, pluginProjectId } = connector;
  const others = candidates.filter(({ id }) => id !== connectorId);
  for (const plugin of plugins) {
    if (plugin.ownerUserId !== ownerUserId) continue;
    if (pluginProjectId !== null && plugin.projectId !== pluginProjectId) continue;
    const without = connectorsForPlugins([plugin], others, {
      chosen: [],
      harness: null,
      allowPersonal: true,
    });
    const need = without.find(
      ({ problem, server }) => problem === 'missing' && isSameAddress(server.url, url),
    );
    if (need) return { id: plugin.id, name: plugin.name, server: need.server.name };
  }
  return undefined;
}

/** The first connector that a plugin needs and that `wanted` leaves out. */
export const leftOut = <One extends { id: string; requiredBy: readonly ConnectorPlugin[] }>(
  held: readonly One[],
  wanted: readonly string[],
): One | undefined => held.find(({ id, requiredBy: by }) => by.length > 0 && !wanted.includes(id));

/**
 * Nothing of the connector would work until somebody allows its tools one by one. A connector of a plugin
 * cannot be denied like this. A single tool can: the plugin goes on with the others.
 */
export const deniesEverything = ({
  defaultEffect,
  allowReadOnly,
}: Omit<ConnectorPolicy, 'locked'>): boolean => defaultEffect === 'deny' && !allowReadOnly;

/** How one signs in, by the headers that the plugin sends and by what the address says about itself. */
export function authForServer(
  { headers = [] }: PluginRemoteServer,
  kind: ConnectorAddressKind,
): { auth: ConnectorAuth; headerName: string | null } {
  const [header] = headers;
  if (header !== undefined) {
    return headers.some((one) => one.toLowerCase() === 'authorization')
      ? { auth: 'bearer_token', headerName: null }
      : { auth: 'static_header', headerName: header };
  }
  return { auth: kind === 'open' ? 'none' : 'oauth', headerName: null };
}

/** The variables that a program of a plugin names and that nobody gives it. */
export const missingVariables = (
  { needs }: { needs: readonly string[] },
  given: { has: (name: string) => boolean },
): string[] => needs.filter((name) => !given.has(name));
