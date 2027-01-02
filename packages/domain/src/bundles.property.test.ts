import { PluginContents, PluginPackage, SkillContent, SkillPackage } from '@yoke/contracts';
import { arbitraryOf, fc, runs } from '@yoke/contracts/testing';
import { describe, expect, it } from 'vitest';
import { type PluginSourceFile, readPlugins } from './plugin-files.ts';
import { oneLine, parseSkillMarkdown } from './skill-markdown.ts';
import { findSkills, readSkill, skillPackage, skillProblem } from './skills.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const options = { maxBytes: 1_000_000, hash: (content: Uint8Array | string) => `#${String(content.length)}` };

const part = fc.oneof(
  fc.constantFrom('a', 'b', 'skills', 'commands', 'agents', 'hooks', '.claude-plugin', '..', '.', ''),
  fc.stringMatching(/^[A-Za-z0-9_ .-]{1,10}$/),
  fc.string({ unit: 'grapheme', maxLength: 6 }),
);
const USUAL = [
  ...[
    '.claude-plugin/plugin.json',
    'plugin.json',
    '.claude-plugin/marketplace.json',
    '.mcp.json',
    'hooks/hooks.json',
  ],
  ...[
    'skills/one/SKILL.md',
    'skills/two/SKILL.md',
    'commands/do.md',
    'agents/who.md',
    'SKILL.md',
    'scripts/run.sh',
  ],
];
const path = fc.oneof(
  fc.constantFrom(...USUAL),
  fc.tuple(fc.constantFrom('a/', 'b/'), fc.constantFrom(...USUAL)).map((parts) => parts.join('')),
  fc.array(part, { minLength: 1, maxLength: 4 }).map((parts) => parts.join('/')),
);

/** What somebody could write into such a file, with the names that mean something at any place. */
const key = fc.constantFrom(
  ...[
    'name',
    'description',
    'version',
    'skills',
    'commands',
    'agents',
    'hooks',
    'mcpServers',
    'source',
    'plugins',
  ],
  ...[
    'PreToolUse',
    'SessionStart',
    'matcher',
    'type',
    'command',
    'args',
    'env',
    'url',
    'headers',
    'timeout',
    'cwd',
  ],
  ...['metadata', 'pluginRoot', 'path', 'content', 'ref', '__proto__'],
);
const word = fc.oneof(
  fc.constantFrom(
    './a',
    '../..',
    '/etc',
    '${HOME}',
    '${user_config.key}',
    'command',
    'https://example.test/mcp',
    '([',
  ),
  fc.string({ unit: 'grapheme', maxLength: 12 }),
);
const json = fc
  .object({ key, maxDepth: 5, maxKeys: 6, values: [word, fc.integer(), fc.boolean(), fc.constant(null)] })
  .map((value) => JSON.stringify(value));
const markdown = fc
  .tuple(fc.array(fc.tuple(key, word)), word)
  .map(([fields, body]) =>
    ['---', ...fields.map(([name, value]) => `${name}: ${value}`), '---', body].join('\n'),
  );
const source: fc.Arbitrary<PluginSourceFile> = fc.record({
  path,
  executable: fc.boolean(),
  content: fc.oneof(json.map(bytes), markdown.map(bytes), fc.uint8Array()),
});
const sources = fc.uniqueArray(source, { maxLength: 12, selector: (file) => file.path });

describe('a folder that somebody else made', () => {
  it('is read without an error, into what the platform takes, and never leads out of it', () => {
    fc.assert(
      fc.property(sources, (files) => {
        for (const { found, package: plugin } of readPlugins(files, options).items) {
          expect(plugin === null).toBe(found.contents === null);
          if (!plugin) continue;
          expect(PluginPackage.parse(plugin)).toEqual(plugin);
          expect(PluginContents.parse(found.contents)).toEqual(found.contents);
          for (const { path } of plugin.files) {
            expect(path.split(/[/\\]/).filter((part) => ['', '.', '..'].includes(part))).toEqual([]);
          }
        }
      }),
      runs(5),
    );
  });

  it('comes out of its package byte for byte', () => {
    const manifest = { path: 'plugin.json', executable: false, content: bytes('{"name":"synthetic"}') };
    const command = { path: 'commands/do.md', executable: false, content: bytes('Do it.') };
    const inner = fc.stringMatching(/^[a-z0-9_ .-]{1,8}$/).filter((name) => !/^\.+$/.test(name));
    const extra = fc.uniqueArray(
      fc.record({
        path: fc.array(inner, { minLength: 1, maxLength: 3 }).map((parts) => ['files', ...parts].join('/')),
        ...{ executable: fc.boolean(), content: fc.uint8Array() },
      }),
      { selector: (file) => file.path },
    );
    fc.assert(
      fc.property(extra, (others) => {
        const files = [manifest, command, ...others];
        const sent = JSON.stringify(readPlugins(files, options).items[0]?.package);
        const back = PluginPackage.parse(JSON.parse(sent)).files.map(({ content, ...file }) => ({
          ...file,
          content: new Uint8Array(Buffer.from(content, 'base64')),
        }));
        expect(back).toEqual(files);
      }),
    );
  });
});

describe('a skill', () => {
  const content = arbitraryOf(SkillContent).map((input) => SkillContent.parse(input));

  it('has one package for the same files in any order, with everything in it', () => {
    const shuffled = content
      .filter(({ files }) => new Set(files.map(({ path }) => path)).size === files.length)
      .chain((one) =>
        fc.tuple(fc.constant(one), fc.shuffledSubarray(one.files, { minLength: one.files.length })),
      );
    fc.assert(
      fc.property(shuffled, ([one, files]) => {
        const sent = skillPackage('synthetic', one);
        expect(skillPackage('synthetic', { ...one, files })).toEqual(sent);
        const back = SkillPackage.parse(JSON.parse(Buffer.from(sent).toString('utf8')));
        const byPath = (list: typeof files) => list.toSorted((a, b) => (a.path < b.path ? -1 : 1));
        expect(back).toEqual({ name: 'synthetic', ...one, files: byPath(one.files) });
      }),
    );
  });

  it('that is found in a folder can be stored, or says why not', () => {
    fc.assert(
      fc.property(sources, (files) => {
        for (const entry of findSkills(files)) {
          const found = readSkill(entry, ({ content }) => content, { maxBytes: 10_000 });
          expect(found.addable).toBe(found.content !== null);
          if (found.content) {
            expect(SkillContent.parse(found.content)).toEqual(found.content);
            expect(skillProblem(found.content, 10_000)).toBeNull();
          } else expect(found.problem).not.toBeNull();
        }
      }),
      runs(3),
    );
  });

  it('shares no file with another one', () => {
    fc.assert(
      fc.property(sources, (files) => {
        const taken = findSkills(files).flatMap(({ skillFile, files: own }) => [skillFile, ...own]);
        expect(new Set(taken).size).toBe(taken.length);
      }),
    );
  });

  it('says in its front matter what was written there as JSON', () => {
    const text = fc.string({ unit: 'binary' });
    fc.assert(
      fc.property(text, text, fc.stringMatching(/^[a-z .\n-]*$/), (name, description, body) => {
        const lines = [
          '---',
          `name: ${JSON.stringify(name)}`,
          `description: ${JSON.stringify(description)}`,
          '---',
        ];
        expect(parseSkillMarkdown([...lines, body].join('\n'))).toEqual({
          ...{ name: oneLine(name) || null, description: oneLine(description), whenToUse: '' },
          ...{ instructions: body.trim(), ignored: [] },
        });
      }),
    );
  });
});
