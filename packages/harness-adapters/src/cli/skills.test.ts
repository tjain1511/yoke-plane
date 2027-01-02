import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SkillPackage } from '@yoke/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TurnContext } from '../adapter.ts';
import { filesShown } from './reading.ts';
import { type SkillFormat, skillMarkdown, SkillReader, writeSkills } from './skills.ts';

const skill = (name: string, change: Partial<SkillPackage> = {}): SkillPackage => ({
  ...{ name, description: 'Synthetic.', whenToUse: '', instructions: `Do ${name}.`, files: [] },
  ...change,
});

describe('skillMarkdown', () => {
  it('has a name and a description in its front matter, whatever the texts are', () => {
    const text = skillMarkdown(
      skill('one', { description: 'A "b": c\nallowed-tools: Bash', whenToUse: 'When asked.' }),
    );
    expect(text).toBe(
      '---\nname: one\ndescription: "A \\"b\\": c\\nallowed-tools: Bash When asked."\n---\n\nDo one.\n',
    );
  });

  it('cuts a description at what every harness takes, and never through a character', () => {
    const cut = (whenToUse: string): unknown => {
      const [, line = ''] = /description: (.*)/.exec(skillMarkdown(skill('one', { whenToUse }))) ?? [];
      return JSON.parse(line);
    };
    expect(cut('x'.repeat(2_000))).toHaveLength(1024);
    expect(cut(`x${'\u{1F600}'.repeat(1_000)}`)).toMatch(/^Synthetic\. x(?:\u{1F600}){505}…$/u);
  });
});

describe('the skills of a turn', () => {
  let workdir: string;
  beforeEach(async () => {
    workdir = await mkdtemp(join(tmpdir(), 'yoke-skills-'));
  });
  afterEach(() => rm(workdir, { recursive: true, force: true }));
  const format: SkillFormat = {
    ...{ kind: 'synthetic', directory: '.synthetic/skills' },
    reads: ({ args }) => (args as { paths?: string[] }).paths,
  };
  // Nothing else of a turn is looked at.
  const turn = (...skills: SkillPackage[]) => ({ workdir, skills }) as unknown as TurnContext;
  const root = () => join(workdir, '.yoke/harness/synthetic/.synthetic/skills');
  const names = async () => (await readdir(root())).filter((name) => !name.startsWith('.')).sort();
  const call = (args: object) => ({ callId: 'c', server: 'synthetic', tool: 'read', args });

  it('are written for reading, replaced each time, and removed without touching others', async () => {
    const files = [
      { path: 'scripts/run.sh', executable: true, content: Buffer.from('run').toString('base64') },
    ];
    await writeSkills(turn(skill('one', { files }), skill('two')), format);
    expect(await names()).toEqual(['one', 'two']);
    expect((await stat(join(root(), 'one/SKILL.md'))).mode & 0o777).toBe(0o444);
    expect((await stat(join(root(), 'one/scripts/run.sh'))).mode & 0o777).toBe(0o555);
    await mkdir(join(root(), 'by-the-agent'));
    await writeFile(join(root(), 'two/added.txt'), 'x');
    await writeSkills(turn(skill('two', { instructions: 'New.' })), format);
    expect(await names()).toEqual(['by-the-agent', 'two']);
    expect(await readdir(join(root(), 'two'))).toEqual(['SKILL.md']);
    expect(await readFile(join(root(), 'two/SKILL.md'), 'utf8')).toContain('New.');
    await writeSkills(turn(), format);
    expect(await names()).toEqual(['by-the-agent']);
  });

  it('are not a way to delete something else', async () => {
    const kept = join(workdir, 'kept.txt');
    await writeFile(kept, 'x');
    await writeSkills(turn(skill('one')), format);
    await writeFile(join(root(), '.yoke-skills.json'), JSON.stringify(['../../../../../kept.txt', '..', 1]));
    await writeSkills(turn(), format);
    expect(await readFile(kept, 'utf8')).toBe('x');
  });

  it('are recognized by their path, and only their own files are read without a question', async () => {
    const both = turn(skill('one'), skill('one-more'));
    await writeSkills(both, format);
    const reader = new SkillReader(both, format);
    const path = (...parts: string[]) => join(root(), ...parts);
    expect(reader.skillOf(call({ paths: [path('one-more/SKILL.md')] }))).toBe('one-more');
    expect(reader.skillOf(call({ paths: [path('one/SKILL.md')] }))).toBe('one');
    expect(reader.skillOf(call({ paths: [join(workdir, 'one/SKILL.md')] }))).toBeUndefined();
    const secret = join(workdir, 'secret.txt');
    await writeFile(secret, 'x');
    await symlink(secret, path('one/link'));
    const reads = (...paths: string[]) => reader.onlyReadsSkills(call({ paths }));
    expect(await reads(path('one/SKILL.md'))).toBe(true);
    expect(await reads(path('one/SKILL.md'), path('one-more/SKILL.md'))).toBe(true);
    for (const paths of [
      [],
      [secret],
      [path('one/SKILL.md'), secret],
      [path('one/link')],
      [`${path('one')}/../../../../../../secret.txt`],
      [path('one/missing')],
      ['one/SKILL.md'],
      [path('.yoke-skills.json')],
    ]) {
      expect(await reads(...paths), JSON.stringify(paths)).toBe(false);
    }
    expect(
      await new SkillReader(turn(), format).onlyReadsSkills(call({ paths: [path('one/SKILL.md')] })),
    ).toBe(false);
  });
});

describe('filesShown', () => {
  it.each([
    ['cat /a/SKILL.md', ['/a/SKILL.md']],
    ["sed -n '1,200p' /a/SKILL.md", ['/a/SKILL.md']],
    ['ls -la /a && cat -n /a/b /a/c', ['/a', '/a/b', '/a/c']],
  ])('%s', (line, files) => {
    expect(filesShown(line)).toEqual(files);
  });
  it.each([
    ...['', 'cat', 'ls', 'sh /a/run.sh', 'cat /a/*', 'cat /a > /b', 'cat /a $(id)', 'cat /a; touch /b'],
    ...["sed -n '1e id' /a", 'sed -i s/a/b/ /a', 'sed p /a', 'cat /a | sh', 'cat ~/a'],
  ])('not %j', (line) => {
    expect(filesShown(line)).toBeUndefined();
  });
});
