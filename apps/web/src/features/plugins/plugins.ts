import type { HarnessKind, PluginContents, PluginSupportByHarness, PluginView } from '@yoke/contracts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import type { SkillChoice } from '../skills/skill-choices.tsx';

/** One of a list to choose from, as skills are. */
export const choiceOf = ({
  id,
  name,
  scope,
  status,
  contents,
}: Pick<PluginView, 'id' | 'name' | 'scope' | 'status' | 'contents'>): SkillChoice => ({
  ...{ id, name, scope },
  description: contents.description === '' ? partsText(contents) : contents.description,
  disabled: status === 'disabled',
});

const counted = (count: number, one: string, many = `${one}s`) =>
  count === 0 ? [] : [`${String(count)} ${count === 1 ? one : many}`];

/** What it consists of, in one line. */
export const partsText = (contents: PluginContents): string =>
  [
    ...counted(contents.skills.length, 'skill'),
    ...counted(contents.commands.length, 'command'),
    ...counted(contents.agents.length, 'subagent'),
    ...counted(contents.hooks.length, 'hook'),
    ...counted(contents.servers.length + contents.remoteServers.length, 'MCP server'),
  ].join(', ') || 'Nothing that a session gets';

/** What each harness leaves out of the plugin. The scripted one is only for tests. */
export function supportOf(
  { agents, hooks }: PluginContents,
  harnesses: PluginSupportByHarness,
): { harness: string; missing: string[] }[] {
  const events = [...new Set(hooks.map(({ event }) => event))];
  return Object.entries(harnesses)
    .filter(([kind]) => kind !== 'fake')
    .map(([kind, support]) => ({
      harness: HARNESS_NAMES[kind as HarnessKind],
      missing: [
        ...(agents.length > 0 && !support.agents ? ['subagents'] : []),
        ...events.filter((event) => !support.hookEvents.includes(event)).map((event) => `hooks for ${event}`),
      ],
    }));
}
