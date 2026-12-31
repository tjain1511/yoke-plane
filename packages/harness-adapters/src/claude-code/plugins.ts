import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { PluginHookEvent } from '@yoke/contracts';
import type { TurnContext } from '../adapter.ts';
import { harnessHome } from '../cli/home.ts';
import { pluginVariables, withVariables } from '../cli/plugins.ts';
import { removeTree } from '../cli/tree.ts';

/** The plugins as Claude Code loads them, for one run: without anything that would run by itself. */
export const NATIVE_PLUGINS = '.yoke-plugins-claude';

/** The first two are run by the platform, before the message. */
export const HOOK_EVENTS: readonly PluginHookEvent[] = [
  ...(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure'] as const),
  ...(['PreCompact', 'PostCompact', 'SubagentStart', 'SubagentStop', 'Stop'] as const),
];

const frontMatter = (fields: Record<string, string | undefined>): string => {
  const lines = Object.entries(fields).filter(([, value]) => value);
  return ['---', ...lines.map(([name, value]) => `${name}: ${JSON.stringify(value)}`), '---', ''].join('\n');
};

/**
 * Writes subagents and commands; the skills of a plugin are written with the others. Of what a file says about
 * itself only a few fields are taken over, because some of the rest would run something or give rights.
 */
export async function writeNativePlugins(turn: TurnContext, kind: string): Promise<void> {
  const root = join(harnessHome(turn, kind), NATIVE_PLUGINS);
  await removeTree(root);
  for (const { name: plugin, agents, commands } of turn.plugins ?? []) {
    const variables = pluginVariables(turn, kind, plugin);
    const write = async (path: string, content: string) => {
      const target = join(root, plugin, path);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, content, { mode: 0o444 });
    };
    await write('.claude-plugin/plugin.json', JSON.stringify({ name: plugin, version: '0.0.0' }));
    for (const { name, description, instructions, tools, disallowedTools } of agents) {
      const about = frontMatter({
        ...{ name, description },
        tools: tools?.join(', '),
        disallowedTools: disallowedTools.join(', '),
      });
      await write(
        `agents/${name.replaceAll(':', '-')}.md`,
        `${about}\n${withVariables(instructions, variables)}\n`,
      );
    }
    for (const { name, description, argumentHint, instructions } of commands) {
      const about = frontMatter({ description, 'argument-hint': argumentHint });
      // Text in there can run a command when it is used.
      const text = withVariables(instructions, variables)
        .replace(/!(?=`)/g, '! ')
        .replace(/```!/g, '``` !');
      await write(`commands/${name.replaceAll(':', '/')}.md`, `${about}\n${text}\n`);
    }
  }
}
