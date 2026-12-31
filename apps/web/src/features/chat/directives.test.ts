import { describe, expect, it } from 'vitest';
import { pluginViews } from '../../demo/demo-plugins.ts';
import { commandsOf, matchingCommands } from './directives.ts';

const plugins = pluginViews(Date.now());

describe('the commands of plugins', () => {
  it('are its commands and its skills, but not those of a disabled plugin', () => {
    expect(commandsOf(plugins).map(({ usage }) => usage)).toEqual([
      '/delivery:ship [ticket]',
      '/delivery:plan <what to build>',
      '/delivery:write-a-plan',
      '/delivery:review-a-change',
      '/notes:take-notes',
    ]);
    expect(commandsOf(plugins.map((plugin) => ({ ...plugin, status: 'disabled' })))).toEqual([]);
  });

  it('are found by the plugin, by their own name, and by a part of it', () => {
    const find = (text: string) => matchingCommands(text, commandsOf(plugins)).map(({ command }) => command);
    expect(find('/')).toHaveLength(5);
    expect(find('/notes')).toEqual(['/notes:take-notes']);
    expect(find('/plan')).toEqual(['/delivery:plan', '/delivery:write-a-plan']);
    expect(find('/delivery:SH')).toEqual(['/delivery:ship']);
    expect(find('/delivery:ship now')).toEqual([]);
    // A command is the whole message.
    expect(find('Please\n/plan')).toEqual([]);
  });
});
