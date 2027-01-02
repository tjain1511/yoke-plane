import {
  MAX_SKILL_INSTRUCTIONS,
  SkillContent,
  SkillFilePath,
  SkillName,
  SkillPackage,
} from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { parseSkillMarkdown } from './skill-markdown.ts';
import { SKILL_TEMPLATES } from './skill-templates.ts';
import {
  canManageSkill,
  canSeeSkill,
  findSkills,
  readSkill,
  repeatedSkillName,
  skillBytes,
  skillFits,
  skillNameFrom,
  skillPackage,
  skillProblem,
  skillScope,
} from './skills.ts';

const base64 = (text: string | Uint8Array) => Buffer.from(text).toString('base64');
const content = (rest: Partial<SkillContent> = {}): SkillContent =>
  SkillContent.parse({ description: 'Does it', instructions: 'Do it.', ...rest });
const file = (path: string, text: string | Uint8Array = 'x') => ({
  path,
  executable: false,
  content: base64(text),
});

describe('SkillName and SkillFilePath', () => {
  it.each(['a', 'review-diff', '2fa', 'a'.repeat(64)])('accepts %s', (name) => {
    expect(SkillName.safeParse(name).success).toBe(true);
  });
  it.each(['', '-a', 'a-', 'A', 'a b', '../a', 'synced', 'anthropic-skills-x', 'a'.repeat(65)])(
    'refuses the name %s',
    (name) => {
      expect(SkillName.safeParse(name).success).toBe(false);
    },
  );
  it.each(['a.md', 'scripts/run.sh', 'a (1).png', 'a/b/c/d.txt'])('accepts the path %s', (path) => {
    expect(SkillFilePath.safeParse(path).success).toBe(true);
  });
  it.each(['', '/a', 'a/', 'a//b', '../a', 'a/../b', '.env', 'a/.git/x', 'a\\b', 'SKILL.md', 'a\nb', '-rf'])(
    'refuses the path %s',
    (path) => {
      expect(SkillFilePath.safeParse(path).success).toBe(false);
    },
  );
});

describe('parseSkillMarkdown', () => {
  it('reads plain, quoted and block text', () => {
    const parsed = parseSkillMarkdown(
      [
        '\uFEFF---',
        'name: "review"',
        'description: >-',
        '  Reviews a diff',
        '  for bugs: all of them.',
        "when_to_use: 'When it''s asked'",
        'license: MIT # as it is',
        '---',
        '',
        '# Review',
        '---',
        'Do it.',
      ].join('\r\n'),
    );
    expect(parsed).toEqual({
      name: 'review',
      description: 'Reviews a diff for bugs: all of them.',
      whenToUse: "When it's asked",
      instructions: '# Review\n---\nDo it.',
      ignored: [],
    });
  });

  it('reads every escape of quoted text, and characters that end a line elsewhere', () => {
    const quoted = JSON.stringify('a\r\nb\fc\td "e" \\f \u2028g');
    expect(parseSkillMarkdown(`---\ndescription: ${quoted}\n---\n`).description).toBe('a b c d "e" \\f g');
  });

  it('continues plain text on indented lines', () => {
    expect(parseSkillMarkdown('---\ndescription: One\n  two\n---\nx').description).toBe('One two');
  });

  it('names fields that would give rights or run something, and takes none', () => {
    const { ignored } = parseSkillMarkdown(
      '---\nname: a\nallowed-tools: Bash(*)\nhooks:\n  PreToolUse:\n    - command: x\n---\nx',
    );
    expect(ignored).toEqual(['allowed-tools', 'hooks']);
  });

  it('takes a file without front matter as instructions', () => {
    expect(parseSkillMarkdown('Do it.')).toMatchObject({
      name: null,
      description: '',
      instructions: 'Do it.',
    });
    expect(parseSkillMarkdown('---\nname: a\nnever closed')).toMatchObject({ name: null });
  });
});

describe('skillProblem', () => {
  const MAX = 10_000;
  it('accepts text, pictures and scripts', () => {
    const files = [file('a/b.sh', '#!/bin/sh\n'), file('a/c.png', new Uint8Array([0x89, 0x50, 0xff, 0]))];
    expect(skillProblem(content({ files }), MAX)).toBeNull();
  });

  it.each([
    ['too much', content({ files: [file('a', 'x'.repeat(MAX))] }), /KiB are allowed/],
    [
      'a program',
      content({ files: [file('a.bin', new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0xff]))] }),
      /neither/,
    ],
    ['one name twice', content({ files: [file('a.md'), file('A.md')] }), /Two files/],
    ['a file as a folder', content({ files: [file('a'), file('a/b')] }), /a file and a folder/],
  ])('refuses %s', (_what, skill, problem) => {
    expect(skillProblem(skill, MAX)).toMatch(problem);
  });

  it.each([
    // In parts, so that nothing takes this file for one that has a credential.
    ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' '),
    ['gh', 'p_', 'a1'.repeat(20)].join(''),
    ['AK', 'IA', 'A1'.repeat(8)].join(''),
    ['sk', '-ant-', 'a1'.repeat(20)].join(''),
  ])('refuses a credential wherever it is', (secret) => {
    expect(skillProblem(content({ instructions: `Use ${secret}` }), MAX)).toMatch(/^The instructions/);
    expect(skillProblem(content({ description: `Use ${secret}` }), MAX)).toMatch(/^The description/);
    const files = [file('a.env', `KEY=${secret}`)];
    expect(skillProblem(content({ files }), MAX)).toMatch(/^a\.env has what looks like a credential/);
  });
});

describe('skillPackage', () => {
  it('is the same for the same content in another order', () => {
    const [one, two] = [file('b'), file('a')];
    const bytes = skillPackage('x', content({ files: [one, two] }));
    expect(Buffer.from(bytes)).toEqual(Buffer.from(skillPackage('x', content({ files: [two, one] }))));
    expect(SkillPackage.parse(JSON.parse(Buffer.from(bytes).toString()))).toMatchObject({ name: 'x' });
  });
});

describe('findSkills and readSkill', () => {
  const folder = (files: Record<string, string>) =>
    Object.entries(files).map(([path, text]) => ({ path, executable: path.endsWith('.sh'), text }));
  const read = (files: Record<string, string>, folderName?: string) =>
    findSkills(folder(files)).map((entry) =>
      readSkill(entry, ({ text }) => Buffer.from(text), { maxBytes: 10_000, folderName }),
    );
  const markdown = (name: string) => `---\nname: ${name}\ndescription: Does ${name}\n---\nDo it.`;

  it('finds every skill of a tree with the files next to it', () => {
    const found = read({
      'README.md': 'x',
      'skills/a/SKILL.md': markdown('a'),
      'skills/a/scripts/run.sh': 'echo',
      'skills/a/.DS_Store': 'x',
      'skills/a/.env': 'x',
      'skills/a/inner/SKILL.md': markdown('inner'),
      'skills/ab/SKILL.md': markdown('ab'),
    });
    expect(found.map(({ path, name, ignored }) => [path, name, ignored])).toEqual([
      ['skills/a', 'a', ['.env', 'inner/SKILL.md']],
      ['skills/ab', 'ab', []],
    ]);
    expect(found[0]?.content?.files).toEqual([
      { path: 'scripts/run.sh', executable: true, content: base64('echo') },
    ]);
  });

  it('takes a folder that is one skill, with its name when it has none', () => {
    expect(read({ 'SKILL.md': '---\ndescription: x\n---\nDo it.' }, 'My Skill')).toMatchObject([
      { path: '', name: 'my-skill', problem: null },
    ]);
  });

  it('says why one cannot be added', () => {
    const problem = (text: string) => read({ 'a/SKILL.md': text })[0];
    expect(problem('Do it.')).toMatchObject({
      content: null,
      problem: expect.stringMatching(/description/) as unknown,
    });
    expect(problem('---\ndescription: x\n---\n')).toMatchObject({ content: null });
    // Another name is all it needs.
    expect(problem(markdown('Not A Name'))).toMatchObject({
      name: 'Not A Name',
      problem: expect.stringMatching(/name/) as unknown,
      content: { instructions: 'Do it.' },
    });
  });

  it('takes none with a wrong name when its files are wrong too', () => {
    const files = { 'a/SKILL.md': markdown('Not A Name'), 'a/run': 'x\0' };
    expect(read(files)[0]).toMatchObject({
      ...{ addable: false, content: null, problem: expect.stringMatching(/^run is neither text/) as unknown },
    });
  });
});

describe('who may do what', () => {
  const owner = { ownerUserId: 'u1', projectId: null };
  const shared = { ownerUserId: null, projectId: null };
  const project = { ownerUserId: null, projectId: 'p1' };
  const actor = (role: 'viewer' | 'member' | 'admin', rest = {}) => ({ userId: 'u1', role, ...rest });

  it('knows the scope', () => {
    expect([owner, project, shared].map(skillScope)).toEqual(['personal', 'project', 'organization']);
  });

  it('keeps personal skills to their owner, admins included', () => {
    expect(canSeeSkill(actor('member'), owner)).toBe(true);
    expect(canSeeSkill({ ...actor('admin'), userId: 'u2' }, owner)).toBe(false);
    expect(canManageSkill({ ...actor('admin'), userId: 'u2' }, owner)).toBe(false);
    expect(canManageSkill(actor('viewer'), owner)).toBe(false);
  });

  it('lets only admins change shared ones', () => {
    for (const skill of [shared, project]) {
      expect(canSeeSkill(actor('member'), skill)).toBe(true);
      expect(canManageSkill(actor('member'), skill)).toBe(false);
      expect(canManageSkill(actor('admin'), skill)).toBe(true);
    }
    expect(canSeeSkill(actor('member', { onlyProjectId: 'p2' }), project)).toBe(false);
  });

  it('fits a session of the owner and of the project', () => {
    const session = { ownerUserId: 'u1', projectId: 'p1' };
    expect([owner, shared, project].every((skill) => skillFits(skill, session))).toBe(true);
    expect(skillFits(owner, { ...session, ownerUserId: 'u2' })).toBe(false);
    expect(skillFits(project, { ...session, projectId: 'p2' })).toBe(false);
  });

  it('finds a name that comes twice', () => {
    expect(repeatedSkillName([{ name: 'a' }, { name: 'b' }, { name: 'a' }])).toBe('a');
    expect(repeatedSkillName([{ name: 'a' }, { name: 'b' }])).toBeUndefined();
  });
});

describe('SKILL_TEMPLATES', () => {
  it.each(SKILL_TEMPLATES.map((template) => [template.name, template] as const))(
    '%s is valid',
    (name, it) => {
      expect(SkillName.parse(name)).toBe(name);
      expect(SkillContent.parse(it.content)).toEqual(it.content);
      expect(skillProblem(it.content, 64 * 1024)).toBeNull();
      expect(skillBytes(it.content)).toBeLessThan(MAX_SKILL_INSTRUCTIONS);
    },
  );
});

it('makes a name of any text', () => {
  expect(skillNameFrom('  My Skill (v2) ')).toBe('my-skill-v2');
  expect(skillNameFrom('…')).toBe('');
});
