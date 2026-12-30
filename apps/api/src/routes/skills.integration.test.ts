import { randomUUID } from 'node:crypto';
import type {
  ErrorEnvelope,
  FoundSkills,
  Session,
  SessionSkillView,
  SkillDetail,
  SkillTemplate,
  SkillVersionView,
  SkillView,
} from '@yoke/contracts';
import { type GitHostFixture, startGitHostFixture } from '@yoke/testing/git-host';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';
import { zipOf } from '../testing/zip.ts';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const ORG = '/api/v1/orgs/acme';
let host: GitHostFixture;
let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let other: TestBrowser;
let viewer: TestBrowser;

const skillFile = (name: string, body = `Do ${name}.`, extra = '') =>
  `---\nname: ${name}\ndescription: Synthetic ${name}.\n${extra}---\n\n${body}\n`;

beforeAll(async () => {
  host = await startGitHostFixture();
  host.addPerson('ada', 'Ada L.');
  await host.addRepository({
    fullName: 'acme/skills',
    private: true,
    writers: ['ada'],
    files: {
      'skills/review/SKILL.md': skillFile('review', 'Review it.', 'allowed-tools: Bash\n'),
      'skills/review/scripts/run.sh': '#!/bin/sh\necho run\n',
      'skills/draft/SKILL.md': 'No front matter.\n',
    },
  });
  await host.addRepository({ fullName: 'open/skills', files: { 'SKILL.md': skillFile('open') } });
  api = await startTestApi({ env: { YOKE_GITHUB_URL: host.url } });
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
  other = await api.browser('member2@example.test');
  viewer = await api.browser('viewer@example.test');
});
afterAll(async () => {
  await api.close();
  await host.close();
});

const content = (instructions = 'Do it.', change: object = {}) => ({
  ...{ description: 'Synthetic.', instructions },
  ...change,
});
const written = (name: string, change: object = {}) => ({
  ...{ from: 'written', name, scope: 'personal', content: content() },
  ...change,
});
async function add(browser: TestBrowser, name: string, change: object = {}): Promise<SkillView> {
  const answer = await browser.post<SkillView>(`${ORG}/skills`, written(name, change));
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body;
}
const refused = ({ status, body }: { status: number; body: unknown }) => [
  status,
  (body as ErrorEnvelope).error.code,
];
const namesOf = async (browser: TestBrowser, path = 'skills') =>
  (await browser.get<{ items: { name: string }[] }>(`${ORG}/${path}`)).body.items.map(({ name }) => name);
const setting = async (key: string, value: unknown) => {
  const change = { scope: 'organization', changes: [{ key, value }] };
  const answer = await admin.call('PUT', `${ORG}/settings`, change);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
};

describe('the catalogue', () => {
  it('has personal skills for their owner alone, and shared ones that only admins change', async () => {
    const own = await add(member, 'own');
    const shared = await add(admin, 'shared', { scope: 'organization' });
    expect(own).toMatchObject({ scope: 'personal', version: 1, manageable: true, status: 'active' });
    expect(await namesOf(member)).toEqual(expect.arrayContaining(['own', 'shared']));
    expect(await namesOf(other)).not.toContain('own');
    expect(refused(await other.get(`${ORG}/skills/${own.id}`))).toEqual([404, 'not_found']);
    expect(refused(await admin.get(`${ORG}/skills/${own.id}`))).toEqual([404, 'not_found']);
    expect((await member.get<SkillDetail>(`${ORG}/skills/${shared.id}`)).body.manageable).toBe(false);
    expect(refused(await member.call('PATCH', `${ORG}/skills/${shared.id}`, { status: 'disabled' }))).toEqual(
      [...[403, 'forbidden']],
    );
    expect(refused(await member.post(`${ORG}/skills`, written('x', { scope: 'organization' })))).toEqual([
      ...[403, 'forbidden'],
    ]);
    expect(refused(await viewer.get(`${ORG}/skills`))).toEqual([403, 'forbidden']);
    // The same name again, also when the first answer got lost.
    const key = randomUUID();
    const first = await member.post<SkillView>(`${ORG}/skills`, written('once'), key);
    expect(await member.post(`${ORG}/skills`, written('once'), key)).toEqual(first);
    expect(refused(await member.post(`${ORG}/skills`, written('once')))).toEqual([409, 'conflict']);
  });

  it('keeps every version, and refuses a change to an old one', async () => {
    const { id } = await add(member, 'versions', { content: content('One.') });
    const put = (basedOn: number, text: string) =>
      member.call<SkillView>('PUT', `${ORG}/skills/${id}/content`, { basedOn, content: content(text) });
    expect((await put(1, 'Two.')).body.version).toBe(2);
    expect(refused(await put(1, 'Three.'))).toEqual([409, 'conflict']);
    expect((await member.get<SkillDetail>(`${ORG}/skills/${id}`)).body.content.instructions).toBe('Two.');
    const versions = await member.get<{ items: SkillVersionView[] }>(`${ORG}/skills/${id}/versions`);
    expect(versions.body.items.map(({ version }) => version)).toEqual([2, 1]);
    const first = await member.get(`${ORG}/skills/${id}/versions/1`);
    expect(first.body).toMatchObject({ instructions: 'One.' });
    expect((await member.call('DELETE', `${ORG}/skills/${id}`)).status).toBe(204);
    expect(refused(await member.get(`${ORG}/skills/${id}`))).toEqual([404, 'not_found']);
    expect(await namesOf(member)).not.toContain('versions');
  });

  it('follows the settings about who may add what from where', async () => {
    const { id } = await add(member, 'before');
    await setting('skill.allowPersonal', false);
    expect(refused(await member.post(`${ORG}/skills`, written('after')))).toEqual([
      ...[422, 'not_allowed_by_policy'],
    ]);
    await setting('skill.allowPersonal', true);
    await setting('skill.allowedSources', ['git']);
    expect(refused(await member.post(`${ORG}/skills`, written('after')))).toEqual([
      ...[422, 'not_allowed_by_policy'],
    ]);
    const body = { basedOn: 1, content: content('x') };
    expect(refused(await member.call('PUT', `${ORG}/skills/${id}/content`, body))).toEqual([
      ...[422, 'not_allowed_by_policy'],
    ]);
    await setting('skill.allowedSources', ['written', 'upload', 'git']);
    await setting('skill.maxBytes', 1024);
    const large = { content: content('x'.repeat(2000)) };
    expect(refused(await member.post(`${ORG}/skills`, written('large', large)))).toEqual([
      ...[400, 'validation_failed'],
    ]);
    await setting('skill.maxBytes', 1024 * 1024);
  });

  it('writes to the audit log what happened, and never what a skill says', async () => {
    const { id } = await add(member, 'audited', { content: content('Synthetic instruction text.') });
    await member.call('PATCH', `${ORG}/skills/${id}`, { onByDefault: true });
    await member.call('DELETE', `${ORG}/skills/${id}`);
    const entries = (await api.audit()).filter(({ action }) => action.startsWith('skill.'));
    expect(entries.map(({ action }) => action)).toEqual(
      expect.arrayContaining(['skill.create', 'skill.update', 'skill.remove']),
    );
    expect(JSON.stringify(entries)).not.toContain('Synthetic instruction text.');
  });

  it('offers templates', async () => {
    const { items } = (await member.get<{ items: SkillTemplate[] }>(`${ORG}/skills/templates`)).body;
    expect(items.length).toBeGreaterThan(1);
  });
});

describe('an import', () => {
  it('shows what an upload has before anything is stored', async () => {
    const files = { 'pack/one/SKILL.md': skillFile('one'), 'pack/one/a.txt': 'a', 'pack/b/SKILL.md': 'x' };
    const folder = Object.entries(files).map(([path, text]) => ({
      ...{ path, content: Buffer.from(text).toString('base64') },
    }));
    const fromFolder = await member.post<FoundSkills>(`${ORG}/skills/read`, { files: folder });
    expect(fromFolder.status, JSON.stringify(fromFolder.body)).toBe(200);
    expect(fromFolder.body.items).toMatchObject([
      { addable: false, content: null },
      { name: 'one', addable: true, content: { instructions: 'Do one.', files: [{ path: 'a.txt' }] } },
    ]);
    const fromZip = await member.call<FoundSkills>('POST', `${ORG}/skills/read`, zipOf(files), {
      'content-type': 'application/zip',
    });
    expect(fromZip.body).toEqual(fromFolder.body);
    const broken = await member.call('POST', `${ORG}/skills/read`, Buffer.from('no zip file'), {
      'content-type': 'application/zip',
    });
    expect(refused(broken)).toEqual([400, 'validation_failed']);
  });

  it('reads a private repository as the person, pins the commit, and follows it when asked', async () => {
    const source = { host: 'github', fullName: 'acme/skills' };
    expect(refused(await member.post(`${ORG}/skills/look`, source))[1]).toBe('git_account_required');
    const token = host.addPersonalToken({ login: 'ada' });
    expect((await member.post(`${ORG}/git/accounts`, { token })).status).toBe(201);

    const found = (await member.post<FoundSkills>(`${ORG}/skills/look`, source)).body;
    const commit = host.git('acme/skills', 'rev-parse', 'main');
    expect(found).toMatchObject({
      commit,
      items: [
        { path: 'skills/draft', addable: false },
        { path: 'skills/review', name: 'review', addable: true, content: null, ignored: ['allowed-tools'] },
      ],
    });
    const imported = await add(member, 'review', {
      ...{ from: 'git', content: undefined, commit },
      source: { ...source, path: 'skills/review' },
    });
    expect(imported.origin).toMatchObject({
      kind: 'git',
      commit,
      path: 'skills/review',
      authenticated: true,
    });
    const detail = (await member.get<SkillDetail>(`${ORG}/skills/${imported.id}`)).body;
    expect(detail.content).toMatchObject({
      instructions: 'Review it.',
      files: [{ path: 'scripts/run.sh', executable: true }],
    });
    const refresh = () => member.post<SkillView>(`${ORG}/skills/${imported.id}/refresh`);
    expect((await refresh()).body.version).toBe(1);
    // Somebody without access gets nothing of it.
    expect(refused(await other.post(`${ORG}/skills/look`, source))[1]).toBe('git_account_required');
    const logs = api.logs.join('\n');
    expect(logs.includes(token)).toBe(false);
  });

  it('reads a public repository without an account', async () => {
    const source = { host: 'github', url: `${host.url}/open/skills` };
    const answer = await other.post<FoundSkills>(`${ORG}/skills/look`, source);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.items).toMatchObject([{ path: '', name: 'open', addable: true }]);
    const imported = await add(other, 'open', { from: 'git', content: undefined, source });
    expect(imported.origin).toMatchObject({ kind: 'git', authenticated: false });
  });
});

describe('the skills of a session', () => {
  const skillsOf = async (browser: TestBrowser, id: string) =>
    (await browser.get<{ items: SessionSkillView[] }>(`${ORG}/sessions/${id}/skills`)).body.items;
  const put = (browser: TestBrowser, id: string, skillIds: string[]) =>
    browser.call('PUT', `${ORG}/sessions/${id}/skills`, { skillIds });

  it('are those chosen, or else those that are on by default', async () => {
    const usual = await add(member, 'usual', { onByDefault: true });
    const chosen = await add(member, 'chosen');
    const names = async (input: object) => {
      const session: Session = await api.createSession(member, input);
      return (await skillsOf(member, session.id)).map(({ name }) => name);
    };
    expect(await names({})).toEqual(['usual']);
    expect(await names({ skillIds: [] })).toEqual([]);
    expect(await names({ skillIds: [chosen.id] })).toEqual(['chosen']);
    await member.call('PATCH', `${ORG}/skills/${usual.id}`, { status: 'disabled' });
    expect(await names({})).toEqual([]);
  });

  it('are changed by the owner alone, to what the owner can use', async () => {
    const mine = await add(member, 'mine');
    const theirs = await add(other, 'theirs');
    const same = await add(admin, 'mine', { scope: 'organization' });
    const { id } = await api.createSession(member);
    expect((await put(member, id, [mine.id])).status).toBe(200);
    expect(await skillsOf(member, id)).toMatchObject([{ name: 'mine', version: 1 }]);
    expect(refused(await put(member, id, [theirs.id]))).toEqual([404, 'not_found']);
    expect(refused(await put(member, id, [mine.id, same.id]))).toEqual([409, 'conflict']);
    expect((await put(other, id, [])).status).toBeGreaterThanOrEqual(403);
    expect(await skillsOf(member, id)).toHaveLength(1);
    await member.call('PATCH', `${ORG}/skills/${mine.id}`, { status: 'disabled' });
    // It keeps what it had, and cannot get it again.
    expect((await put(member, id, [mine.id])).status).toBe(200);
    expect((await put(member, id, [])).status).toBe(200);
    expect(refused(await put(member, id, [mine.id]))).toEqual([422, 'not_allowed_by_policy']);
  });
});
