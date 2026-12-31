import {
  type PluginContents,
  type PluginDifference,
  type PluginHook,
  type PluginPackage,
  type PluginServer,
  type PluginSourceKind,
  type PluginUpdate,
} from '@yoke/contracts';
import { coversGitOwner, ownerOf } from './git.ts';
import { type Actor, allows } from './permissions.ts';
import type { ResolvedSettings } from './settings.ts';
import { skillFits, type SkillOwner } from './skills.ts';

/** Plugins belong to somebody as skills do, and fit the same sessions. */
export type PluginOwner = SkillOwner;
export const pluginFits = skillFits;

/** Whether the actor sees the plugin at all. */
export const canSeePlugin = (actor: Actor, plugin: PluginOwner): boolean =>
  allows(actor, 'plugin.use') &&
  (plugin.ownerUserId === null || plugin.ownerUserId === actor.userId) &&
  (plugin.projectId === null ||
    actor.onlyProjectId === undefined ||
    actor.onlyProjectId === plugin.projectId);

/** Whether the actor may change the plugin, or add one like it. */
export const canManagePlugin = (actor: Actor, plugin: PluginOwner): boolean =>
  plugin.ownerUserId === null
    ? allows(actor, 'plugin.manage_shared')
    : plugin.ownerUserId === actor.userId && allows(actor, 'plugin.manage_own');

type PluginSettings = Pick<
  ResolvedSettings,
  'plugin.enabled' | 'plugin.allowPersonal' | 'plugin.allowedSources' | 'plugin.allowedOwners'
>;

/** Where a plugin would come from, and for whom. */
export interface PluginAddition {
  from: PluginSourceKind;
  personal: boolean;
  /** `owner/name` with its host, for a repository. */
  repository?: { host: string; fullName: string };
}

/** The setting that is in the way of adding a plugin like this, or of updating it. */
export function pluginDenial(
  settings: PluginSettings,
  { from, personal, repository }: PluginAddition,
): keyof PluginSettings | undefined {
  if (!settings['plugin.enabled'].value) return 'plugin.enabled';
  if (personal && !settings['plugin.allowPersonal'].value) return 'plugin.allowPersonal';
  if (!settings['plugin.allowedSources'].value.includes(from)) return 'plugin.allowedSources';
  const owners = settings['plugin.allowedOwners'].value;
  if (
    repository &&
    owners.length > 0 &&
    !coversGitOwner(owners, `${repository.host}/${ownerOf(repository.fullName)}`)
  ) {
    return 'plugin.allowedOwners';
  }
  return undefined;
}

/** Whether a turn gets the plugin, by the settings as they are now. */
export const pluginAllowed = (
  settings: Pick<ResolvedSettings, 'plugin.enabled' | 'plugin.allowPersonal'>,
  { ownerUserId }: Pick<PluginOwner, 'ownerUserId'>,
): boolean =>
  settings['plugin.enabled'].value && (ownerUserId === null || settings['plugin.allowPersonal'].value);

/** Why, in words for the person. */
export const PLUGIN_DENIALS: Record<keyof PluginSettings, string> = {
  'plugin.enabled': 'plugins are turned off here',
  'plugin.allowPersonal': 'personal plugins are turned off here',
  'plugin.allowedSources': 'plugins cannot be added in this way here',
  'plugin.allowedOwners': 'plugins cannot be imported from repositories of this owner here',
};

/** Whether what somebody confirmed is what the plugin runs. A plugin that runs nothing needs no word. */
export const isAcknowledged = (
  contents: Pick<PluginContents, 'runs'>,
  acknowledge: string | undefined,
  before?: Pick<PluginContents, 'runs'>,
): boolean => contents.runs === null || contents.runs === acknowledge || contents.runs === before?.runs;

function difference<T>(
  before: readonly T[],
  after: readonly T[],
  keyOf: (item: T) => string,
): PluginDifference {
  const old = new Map(before.map((item) => [keyOf(item), JSON.stringify(item)]));
  const now = new Map(after.map((item) => [keyOf(item), JSON.stringify(item)]));
  return {
    added: [...now.keys()].filter((key) => !old.has(key)),
    changed: [...now].filter(([key, text]) => old.has(key) && old.get(key) !== text).map(([key]) => key),
    removed: [...old.keys()].filter((key) => !now.has(key)),
  };
}

/** A hook has no name: another command is another hook. */
export const hookLabel = ({ event, matcher, command, args }: PluginHook): string =>
  `${event}${matcher === '' ? '' : ` (${matcher})`}: ${[command, ...(args ?? [])].join(' ')}`;
export const serverLabel = ({ name, command, args }: PluginServer): string =>
  `${name}: ${[command, ...args].join(' ')}`;

/** What an update would change. */
export function pluginChanges(
  before: PluginContents,
  after: PluginContents,
): Pick<PluginUpdate, 'hooks' | 'servers' | 'scripts' | 'parts'> {
  const parts = ({ skills, commands, agents }: PluginContents) => [
    ...skills.map((part) => ({ ...part, key: `skill ${part.name}` })),
    ...commands.map((part) => ({ ...part, key: `command ${part.name}` })),
    ...agents.map((part) => ({ ...part, key: `subagent ${part.name}` })),
  ];
  return {
    hooks: difference(before.hooks, after.hooks, hookLabel),
    servers: difference(before.servers, after.servers, serverLabel),
    scripts: difference(before.scripts, after.scripts, ({ path }) => path),
    parts: difference(parts(before), parts(after), ({ key }) => key),
  };
}

/** The one form of a version that is stored, hashed and sent to machines. */
export const pluginPackageBytes = (plugin: PluginPackage): Uint8Array =>
  new TextEncoder().encode(
    JSON.stringify({
      name: plugin.name,
      skills: plugin.skills,
      commands: plugin.commands,
      agents: plugin.agents,
      hooks: plugin.hooks,
      servers: plugin.servers,
      files: [...plugin.files].sort((a, b) => (a.path < b.path ? -1 : 1)),
    } satisfies PluginPackage),
  );
