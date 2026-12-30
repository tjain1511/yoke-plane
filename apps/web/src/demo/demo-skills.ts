import {
  CreateSkill,
  type FoundSkills,
  PutSessionSkills,
  PutSkillContent,
  type SessionSkillView,
  type SkillContent,
  type SkillDetail,
  type SkillOrigin,
  type SkillTemplate,
  type SkillVersionView,
  type SkillView,
  UpdateSkill,
} from '@yoke/contracts';
import { demoId, PROJECT_ID, SESSION_IDS, timestamps, USER_ID } from './demo-data.ts';

const DAY = 24 * 60 * 60_000;

export const SKILL_IDS = {
  commit: demoId('025', 1),
  review: demoId('025', 2),
  release: demoId('025', 3),
  handover: demoId('025', 4),
} as const;

const file = (path: string, text: string, executable = false) => ({ path, executable, content: btoa(text) });

const CONTENTS = {
  commit: {
    description: 'Writes a commit message in the Conventional Commits form from the staged changes.',
    whenToUse: 'Use when asked to commit, or to write or improve a commit message.',
    instructions:
      '# Write a conventional commit\n\n1. Read what is staged: `git diff --cached`.\n2. Decide on one type. `references/types.md` lists them.\n3. Write the subject as `type(scope): what the commit does`, in at most 72 characters.\n\nShow the message before you commit.',
    files: [
      file('references/types.md', '# Types\n\n- feat: something new for users\n- fix: a repaired fault\n'),
    ],
  },
  review: {
    description: 'Reviews a change for faults that matter, and says where they are.',
    whenToUse: 'Use when asked for a review.',
    instructions:
      '# Review a change\n\n1. Read the whole difference before you say anything.\n2. Look for faults first, and for style last.\n3. Name the file and the line of each finding.\n',
    files: [],
  },
  release: {
    description: 'Prepares a release of the website, from the notes to the tag.',
    whenToUse: 'Use when asked to release the website.',
    instructions:
      '# Release the website\n\n1. Run `scripts/check.sh`.\n2. Write the notes.\n3. Propose the tag.\n',
    files: [
      file('scripts/check.sh', '#!/bin/sh\nset -eu\nnpm test\nnpm run build\n', true),
      file('templates/notes.md', '# What is new\n\n# What was repaired\n'),
    ],
  },
  handover: {
    description: 'Sums up the work of a session so that somebody else can go on.',
    whenToUse: '',
    instructions: '# Hand over\n\nSay what was done, what is open, and what to try next.\n',
    files: [],
  },
} satisfies Record<string, SkillContent>;

const sizeOf = ({ instructions, files }: SkillContent) =>
  instructions.length + files.reduce((sum, { content }) => sum + atob(content).length, 0);

export function skillDetails(now: number): SkillDetail[] {
  const at = timestamps(now);
  const skill = (
    key: keyof typeof CONTENTS,
    name: string,
    change: Partial<SkillView> & { origin?: SkillOrigin } = {},
  ): SkillDetail => {
    const content = CONTENTS[key];
    return {
      ...{ id: SKILL_IDS[key], name, content },
      ...{ description: content.description, whenToUse: content.whenToUse },
      ...{ scope: 'organization', projectId: null, status: 'active', onByDefault: false, version: 1 },
      origin: { kind: 'written' },
      ...{ fileCount: content.files.length, bytes: sizeOf(content), manageable: true },
      ...{ createdAt: at(-12 * DAY), updatedAt: at(-2 * DAY) },
      ...change,
    };
  };
  return [
    skill('commit', 'conventional-commit', { onByDefault: true, version: 3 }),
    skill('handover', 'handover', { scope: 'personal', origin: { kind: 'upload' }, status: 'disabled' }),
    skill('release', 'release-website', {
      ...{ scope: 'project', projectId: PROJECT_ID },
      origin: {
        ...{
          kind: 'git',
          host: 'github',
          fullName: 'acme/playbook',
          url: 'https://github.com/acme/playbook',
        },
        ...{ path: 'skills/release', ref: null, commit: '4f1c0de9'.repeat(5), authenticated: true },
      },
    }),
    skill('review', 'review-change'),
  ];
}

const view = ({ content: _content, ...skill }: SkillDetail): SkillView => skill;
export const listSkills = (skills: readonly SkillDetail[]) => ({
  items: skills.map(view),
  nextCursor: null,
});

const TEMPLATES: SkillTemplate[] = [
  { name: 'conventional-commit', content: CONTENTS.commit },
  { name: 'review-diff', content: CONTENTS.review },
];

/** What a repository or an upload of the demo has: one to add, one with a wrong name, one that is broken. */
const FOUND: FoundSkills = {
  commit: '4f1c0de9'.repeat(5),
  items: [
    {
      ...{ path: 'skills/release', name: 'release', description: CONTENTS.release.description },
      ...{ content: null, addable: true, problem: null, ignored: ['allowed-tools'] },
    },
    {
      ...{ path: 'skills/Data Import', name: 'Data Import', description: 'Loads a file into the warehouse.' },
      ...{ content: null, addable: true, problem: 'it needs another name here', ignored: [] },
    },
    {
      ...{ path: 'skills/draft', name: 'draft', description: '', content: null, addable: false },
      ...{ problem: 'SKILL.md has no description', ignored: [] },
    },
  ],
  truncated: false,
};

const json = (body: unknown, status = 200) => Response.json(body, { status });
const refuse = (status: number, code: string, message: string) =>
  json({ error: { code, message, details: {} } }, status);

/** Skills of the demo. Changes last until the page is reloaded. */
export function createDemoSkills(now: number) {
  let skills = skillDetails(now);
  const granted = new Map<string, string[]>([
    [SESSION_IDS.streaming, [SKILL_IDS.commit, SKILL_IDS.review]],
    [SESSION_IDS.approval, [SKILL_IDS.commit]],
  ]);
  const save = (skill: SkillDetail, status = 200) => {
    skills = [...skills.filter(({ id }) => id !== skill.id), skill].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    return json(view(skill), status);
  };
  const withContent = (skill: SkillDetail, content: SkillContent, origin: SkillOrigin): SkillDetail => ({
    ...{ ...skill, content, origin },
    ...{ description: content.description, whenToUse: content.whenToUse },
    ...{ fileCount: content.files.length, bytes: sizeOf(content), updatedAt: new Date().toISOString() },
  });

  function create(body: unknown) {
    const input = CreateSkill.parse(body);
    const { name, scope, projectId = null, onByDefault } = input;
    if (skills.some((skill) => skill.name === name && skill.projectId === projectId)) {
      return refuse(409, 'conflict', 'a skill with this name already exists');
    }
    const [template] = skillDetails(Date.now());
    if (!template) return refuse(500, 'internal', 'The demo has no skills.');
    const origin: SkillOrigin =
      input.from === 'git'
        ? {
            ...{ kind: 'git', host: input.source.host, fullName: input.source.fullName ?? 'acme/playbook' },
            ...{ url: 'https://github.com/acme/playbook', path: input.source.path, ref: null },
            ...{ commit: input.commit ?? '4f1c0de9'.repeat(5), authenticated: true },
          }
        : { kind: input.from };
    return save(
      withContent(
        {
          ...{ ...template, id: crypto.randomUUID(), name, scope, projectId, onByDefault, version: 1 },
          createdAt: new Date().toISOString(),
        },
        input.from === 'git' ? CONTENTS.release : input.content,
        origin,
      ),
      201,
    );
  }

  const versionsOf = ({ version, origin, fileCount, bytes }: SkillDetail): SkillVersionView[] =>
    Array.from({ length: version }, (_, index) => ({
      ...{ version: version - index, origin, fileCount, bytes },
      createdBy: { id: USER_ID, displayName: 'Ada Lovelace', email: 'ada@example.test' },
      createdAt: timestamps(now)(-(2 + index * 4) * DAY),
    }));

  function one(skill: SkillDetail, method: string, rest: string[], body: unknown) {
    const [action, version] = rest;
    if (action === 'versions') {
      return json(version === undefined ? { items: versionsOf(skill), nextCursor: null } : skill.content);
    }
    if (action === 'refresh') return json(view(skill));
    if (action === 'content') {
      const { content } = PutSkillContent.parse(body);
      return save({ ...withContent(skill, content, { kind: 'written' }), version: skill.version + 1 });
    }
    if (method === 'GET') return json(skill);
    if (method === 'DELETE') {
      skills = skills.filter(({ id }) => id !== skill.id);
      return new Response(null, { status: 204 });
    }
    const { status, onByDefault } = UpdateSkill.parse(body);
    return save({
      ...skill,
      ...(status !== undefined && { status }),
      ...(onByDefault !== undefined && { onByDefault }),
    });
  }

  /** `null` for a resource that is not about skills. */
  function route(method: string, path: string[], body: unknown): Response | null {
    const [resource, id, ...rest] = path;
    if (resource !== 'skills') return null;
    if (id === undefined) return method === 'GET' ? json(listSkills(skills)) : create(body);
    if (id === 'templates') return json({ items: TEMPLATES, nextCursor: null });
    if (id === 'look') return json(FOUND);
    if (id === 'read') {
      const items = FOUND.items.map((item) => (item.addable ? { ...item, content: CONTENTS.release } : item));
      return json({ ...FOUND, commit: null, items });
    }
    const skill = skills.find((item) => item.id === id);
    return skill ? one(skill, method, rest, body) : refuse(404, 'not_found', 'There is no such skill.');
  }

  /** Without a choice: those that are on by default. */
  const grant = (sessionId: string, skillIds: string[] | undefined) => {
    const byDefault = skills.filter((skill) => skill.onByDefault && skill.status === 'active');
    granted.set(sessionId, skillIds ?? byDefault.map(({ id }) => id));
  };
  function sessionRoute(sessionId: string, method: string, body: unknown): Response {
    if (method === 'PUT') grant(sessionId, PutSessionSkills.parse(body).skillIds);
    const ids = granted.get(sessionId) ?? [];
    const items = skills
      .filter(({ id }) => ids.includes(id))
      .map(({ id, name, description, scope, status, version }): SessionSkillView => ({
        ...{ id, name, description, scope, status, version },
        grantedAt: new Date(now).toISOString(),
      }));
    return json({ items, nextCursor: null });
  }
  return { route, sessionRoute, grant };
}
