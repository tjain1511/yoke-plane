import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginPackage } from '@yoke/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TurnContext } from '../adapter.ts';
import { syntheticPlugin } from '../testing/plugin.ts';
import { pluginData, pluginRoot, usedCommand, withArguments, writePlugins } from './plugins.ts';

describe('withArguments', () => {
  it.each([
    ['Do $ARGUMENTS.', 'a "b c"', 'Do a "b c".'],
    ['$0 then $1', `one 'two words'`, 'one then two words'],
    ['$ARGUMENTS[1]!', String.raw`a b\ c`, 'b c!'],
    ['$0 and $4', 'one', 'one and $4'],
    [String.raw`costs \$1 for $0`, 'me', 'costs $1 for me'],
    ['Nothing named.', 'more', 'Nothing named.\n\nARGUMENTS: more'],
    ['Nothing named.', '', 'Nothing named.'],
    ['Do "$ARGUMENTS".', '', 'Do "".'],
    ['$0', '$1 x', '$1'],
    ['a $100 bill', 'x', 'a $100 bill\n\nARGUMENTS: x'],
    ['$0', 'say"no more"', 'sayno more'],
  ])('%s with %s', (text, words, expected) => {
    expect(withArguments(text, words)).toBe(expected);
  });
});

describe('the plugins of a turn', () => {
  let workdir: string;
  beforeEach(async () => {
    workdir = await mkdtemp(join(tmpdir(), 'yoke-plugins-'));
  });
  afterEach(() => rm(workdir, { recursive: true, force: true }));
  // Nothing else of a turn is looked at.
  const turn = (...plugins: PluginPackage[]) =>
    ({ workdir, plugins, harnessSessionId: null }) as unknown as TurnContext;

  it('are written anew each time, and all of one that is gone is deleted', async () => {
    await writePlugins(turn(syntheticPlugin({ name: 'one' }), syntheticPlugin({ name: 'two' })), 'fake');
    const hook = join(pluginRoot(turn(), 'fake', 'one'), 'hooks/run.sh');
    expect(await readFile(hook, 'utf8')).toMatch(/^#!/);
    expect((await stat(hook)).mode & 0o777).toBe(0o555);
    await writePlugins(turn(syntheticPlugin({ name: 'two' })), 'fake');
    expect(await readdir(join(pluginRoot(turn(), 'fake', 'two'), '..'))).toEqual(['two']);
    expect(await readdir(join(pluginData(turn(), 'fake', 'two'), '..'))).toEqual(['two']);
    await writePlugins(turn(), 'fake');
    expect(await readdir(join(pluginData(turn(), 'fake', 'two'), '..'))).toEqual([]);
  });

  it('have commands and skills that a message can name', () => {
    const one = turn(syntheticPlugin());
    const root = pluginRoot(one, 'fake', 'demo');
    expect(usedCommand('/demo:hello Ada', one, 'fake')).toEqual({
      command: 'demo:hello',
      text: `Say hello to Ada, as ${root}/words.txt says.`,
    });
    expect(usedCommand('  /demo:tidy\nthis file', one, 'fake')).toEqual({
      command: 'demo:tidy',
      text: 'Use the skill demo:tidy.\n\nthis file',
    });
    for (const other of ['/demo:none', '/other:hello', 'say /demo:hello', '/hello']) {
      expect(usedCommand(other, one, 'fake')).toBeUndefined();
    }
  });
});
