import type { PluginView } from '@yoke/contracts';
import type { SkillChoice } from '../skills/skill-choices.tsx';
import { ServersOfChoice } from './plugin-servers.tsx';
import { choiceOf } from './plugins.ts';

/** One of a list to choose from, with the servers that it brings and what they still need. */
export const withServers = (
  plugin: Pick<PluginView, 'id' | 'name' | 'scope' | 'status' | 'contents' | 'servers'>,
): SkillChoice => ({
  ...choiceOf(plugin),
  more: plugin.status === 'active' && (
    <ServersOfChoice plugin={plugin.name} pluginId={plugin.id} servers={plugin.servers} />
  ),
});
