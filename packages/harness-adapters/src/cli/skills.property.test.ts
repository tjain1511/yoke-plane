import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { SkillName, SkillPackage } from '@yoke/contracts';
import { arbitraryOf, fc, runs } from '@yoke/contracts/testing';
import { afterAll, expect, it } from 'vitest';
import type { TurnContext } from '../adapter.ts';
import { type SkillFormat, skillMarkdown, writeSkills } from './skills.ts';

const workdir = await mkdtemp(join(tmpdir(), 'yoke-skills-'));
afterAll(() => rm(workdir, { recursive: true, force: true }));

const text = fc.string({ unit: 'binary' });
const parts = fc.array(fc.stringMatching(/^[a-z0-9_][a-z0-9_ .-]{0,5}[a-z0-9_]$/), {
  minLength: 1,
  maxLength: 3,
});
/** What one person has: no name twice, and no file where another one needs a folder. */
const files = fc
  .uniqueArray(
    fc.record({
      path: parts.map((parts) => parts.join('/')),
      executable: fc.boolean(),
      content: fc.uint8Array().map((bytes) => Buffer.from(bytes).toString('base64')),
    }),
    { selector: ({ path }) => path, maxLength: 4 },
  )
  .filter((all) => all.every((one) => !all.some((other) => other.path.startsWith(`${one.path}/`))));
const skills = fc.uniqueArray(
  fc
    .record({ name: arbitraryOf(SkillName), description: text, whenToUse: text, instructions: text, files })
    .filter((one) => SkillPackage.safeParse(one).success),
  { selector: ({ name }) => name, maxLength: 3 },
);

it('a harness finds exactly the files of the skills of this turn, whatever the turn before had', async () => {
  const format: SkillFormat = { kind: 'synthetic', directory: 'skills', reads: () => undefined };
  const root = join(workdir, '.yoke/harness/synthetic/skills');
  const found = async () => {
    const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
    const names = entries
      .filter((entry) => entry.isFile())
      .map((entry) => relative(root, join(entry.parentPath, entry.name)))
      .filter((name) => name !== '.yoke-skills.json');
    return Object.fromEntries(
      await Promise.all(
        names.map(async (name) => {
          const executable = ((await stat(join(root, name))).mode & 0o111) !== 0;
          return [
            name,
            { executable, content: (await readFile(join(root, name))).toString('base64') },
          ] as const;
        }),
      ),
    );
  };
  await fc.assert(
    fc.asyncProperty(skills, async (skills) => {
      // Nothing else of a turn is looked at.
      await writeSkills({ workdir, skills } as unknown as TurnContext, format);
      const expected = skills.flatMap((skill) => [
        [
          `${skill.name}/SKILL.md`,
          { executable: false, content: Buffer.from(skillMarkdown(skill)).toString('base64') },
        ] as const,
        ...skill.files.map(({ path, ...file }) => [`${skill.name}/${path}`, file] as const),
      ]);
      expect(await found()).toEqual(Object.fromEntries(expected));
    }),
    runs(0.5),
  );
});

it('the front matter of a skill has two lines, and a description that every harness takes', () => {
  const long = fc.tuple(fc.nat(1_100), text).map(([length, end]) => 'x'.repeat(length) + end);
  fc.assert(
    fc.property(arbitraryOf(SkillName), long, long, (name, description, whenToUse) => {
      const markdown = skillMarkdown({ name, description, whenToUse, instructions: '', files: [] });
      const [, first, second = '', end] = markdown.split('\n');
      expect([first, end]).toEqual([`name: ${name}`, '---']);
      const told = JSON.parse(second.replace('description: ', '')) as string;
      expect(told.length).toBeLessThanOrEqual(1024);
      expect(Buffer.from(told).toString()).toBe(told);
    }),
  );
});
