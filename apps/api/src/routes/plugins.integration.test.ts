import { randomUUID } from 'node:crypto';
import type {
  ErrorEnvelope,
  FoundPlugins,
  PluginFileView,
  PluginList,
  PluginUpdate,
  PluginView,
  SessionPluginView,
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

const pluginFiles = (hook = 'echo hi') => ({
  '.claude-plugin/plugin.json': JSON.stringify({ name: 'helper', description: 'Synthetic.', version: '1' }),
  'skills/tidy/SKILL.md': '---\nname: tidy\ndescription: Synthetic tidying.\n---\nTidy up.\n',
  'commands/hello.md': '---\ndescription: Says hello.\n---\nHello $ARGUMENTS',
  'hooks/hooks.json': JSON.stringify({
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command: '"${CLAUDE_PLUGIN_ROOT}/hooks/start.sh"' }] }],
    },
  }),
  'hooks/start.sh': `#!/bin/sh\n${hook}\n`,
});
const below = (folder: string, files: Record<string, string>) =>
  Object.fromEntries(Object.entries(files).map(([path, text]) => [`${folder}/${path}`, text]));

beforeAll(async () => {
  host = await startGitHostFixture();
  await host.addRepository({ fullName: 'open/helper', files: pluginFiles() });
  await host.addRepository({
    fullName: 'open/market',
    files: {
      '.claude-plugin/marketplace.json': JSON.stringify({
        plugins: [
          { name: 'helper', source: './plugins/helper' },
          { name: 'far', source: { source: 'github', repo: 'open/far' } },
        ],
      }),
      ...below('plugins/helper', pluginFiles()),
    },
  });
  await host.addRepository({ fullName: 'open/none', files: { 'README.md': 'x' } });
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

const errorOf = (body: unknown) => (body as ErrorEnvelope).error;
const refused = ({ status, body }: { status: number; body: unknown }) => [status, errorOf(body).code];
const setting = async (key: string, value: unknown) => {
  const change = { scope: 'organization', changes: [{ key, value }] };
  const answer = await admin.call('PUT', `${ORG}/settings`, change);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
};
const zipped = (files: Record<string, string> = pluginFiles()) => ({ zip: zipOf(files).toString('base64') });

async function uploaded(browser: TestBrowser, name: string, change: object = {}): Promise<PluginView> {
  const look = await browser.post<FoundPlugins>(`${ORG}/plugins/read`, zipped());
  expect(look.status, JSON.stringify(look.body)).toBe(200);
  const answer = await browser.post<PluginView>(`${ORG}/plugins`, {
    ...{ from: 'upload', name, scope: 'personal', upload: zipped() },
    ...{ acknowledge: look.body.items[0]?.contents?.runs, ...change },
  });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body;
}

describe('an import', () => {
  it('shows what a repository has, stores nothing unseen, and pins the commit', async () => {
    const source = { host: 'github', url: `${host.url}/open/helper` };
    const look = await member.post<FoundPlugins>(`${ORG}/plugins/look`, source);
    expect(look.status, JSON.stringify(look.body)).toBe(200);
    const { commit, items, harnesses } = look.body;
    expect(commit).toBe(host.git('open/helper', 'rev-parse', 'main'));
    expect(harnesses['fake']).toMatchObject({ agents: false });
    const [found] = items;
    expect(found).toMatchObject({
      ...{ name: 'helper', path: '', problem: null },
      contents: {
        ...{ skills: [{ name: 'tidy' }], commands: [{ name: 'hello' }] },
        hooks: [{ event: 'SessionStart' }],
        scripts: [{ path: 'hooks/hooks.json' }, { path: 'hooks/start.sh' }],
      },
    });
    const wish = { from: 'git', name: 'helper', scope: 'personal', source, commit };
    const unseen = await member.post(`${ORG}/plugins`, wish);
    expect(refused(unseen)).toEqual([409, 'conflict']);
    expect(errorOf(unseen.body).details).toMatchObject({ reason: 'not_acknowledged' });
    const runs = found?.contents?.runs ?? '';
    const key = randomUUID();
    const added = await member.post<PluginView>(`${ORG}/plugins`, { ...wish, acknowledge: runs }, key);
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect(added.body).toMatchObject({ version: 1, origin: { kind: 'git', commit, authenticated: false } });
    expect(await member.post(`${ORG}/plugins`, { ...wish, acknowledge: runs }, key)).toEqual(added);

    const file = await member.get<PluginFileView>(
      `${ORG}/plugins/${added.body.id}/file?path=${encodeURIComponent('hooks/start.sh')}`,
    );
    expect(file.body).toMatchObject({ text: '#!/bin/sh\necho hi\n', truncated: false });
    expect(refused(await member.get(`${ORG}/plugins/${added.body.id}/file?path=none`))).toEqual([
      ...[404, 'not_found'],
    ]);
  });

  it('takes one of several plugins, by the list of the repository', async () => {
    const source = { host: 'github', url: `${host.url}/open/market` };
    const { commit, items } = (await member.post<FoundPlugins>(`${ORG}/plugins/look`, source)).body;
    expect(items).toMatchObject([
      { name: 'helper', path: 'plugins/helper' },
      { name: 'far', contents: null, elsewhere: { url: 'https://github.com/open/far' } },
    ]);
    const added = await member.post<PluginView>(`${ORG}/plugins`, {
      ...{ from: 'git', name: 'of-market', scope: 'personal', commit },
      ...{ source: { ...source, path: 'plugins/helper' }, acknowledge: items[0]?.contents?.runs },
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect(added.body.origin).toMatchObject({ path: 'plugins/helper' });
    const nothing = { host: 'github', url: `${host.url}/open/none` };
    expect(refused(await member.post(`${ORG}/plugins/look`, nothing))).toEqual([400, 'validation_failed']);
  });

  it('shows what an update changes, and wants a word when other things would run', async () => {
    const source = { host: 'github', url: `${host.url}/open/updated` };
    await host.addRepository({ fullName: 'open/updated', files: pluginFiles() });
    const { commit, items } = (await member.post<FoundPlugins>(`${ORG}/plugins/look`, source)).body;
    const { id } = (
      await member.post<PluginView>(`${ORG}/plugins`, {
        ...{ from: 'git', name: 'updated', scope: 'personal', source, commit },
        acknowledge: items[0]?.contents?.runs,
      })
    ).body;
    const look = async () => (await member.post<PluginUpdate>(`${ORG}/plugins/${id}/look`)).body;
    expect((await look()).changed).toBe(false);
    await host.commit('open/updated', { 'hooks/start.sh': '#!/bin/sh\necho other\n' });
    const update = await look();
    expect(update).toMatchObject({ changed: true, scripts: { changed: ['hooks/start.sh'] } });
    const refresh = (acknowledge?: string | null) =>
      member.post<PluginView>(`${ORG}/plugins/${id}/refresh`, {
        commit: update.commit,
        ...(acknowledge && { acknowledge }),
      });
    expect(refused(await refresh())).toEqual([409, 'conflict']);
    expect((await member.get<PluginView>(`${ORG}/plugins/${id}`)).body.version).toBe(1);
    expect((await refresh(update.contents.runs)).body).toMatchObject({ version: 2 });
    // Nothing that runs changes: no word is needed.
    await host.commit('open/updated', { 'README.md': 'Synthetic.' });
    const next = await look();
    const done = await member.post<PluginView>(`${ORG}/plugins/${id}/refresh`, { commit: next.commit });
    expect(done.body.version).toBe(3);
    const versions = await member.get<{ items: { version: number }[] }>(`${ORG}/plugins/${id}/versions`);
    expect(versions.body.items.map(({ version }) => version)).toEqual([3, 2, 1]);
  });
});

describe('the catalogue', () => {
  it('has personal plugins for their owner alone, and shared ones that only admins change', async () => {
    const own = await uploaded(member, 'own');
    const shared = await uploaded(admin, 'shared', { scope: 'organization' });
    const names = async (browser: TestBrowser) =>
      (await browser.get<PluginList>(`${ORG}/plugins`)).body.items.map(({ name }) => name);
    expect(await names(member)).toEqual(expect.arrayContaining(['own', 'shared']));
    expect(await names(other)).not.toContain('own');
    expect(refused(await other.get(`${ORG}/plugins/${own.id}`))).toEqual([404, 'not_found']);
    expect(refused(await other.get(`${ORG}/plugins/${own.id}/file?path=hooks/start.sh`))).toEqual([
      ...[404, 'not_found'],
    ]);
    const disable = { status: 'disabled' };
    expect(refused(await member.call('PATCH', `${ORG}/plugins/${shared.id}`, disable))).toEqual([
      ...[403, 'forbidden'],
    ]);
    const wish = { from: 'upload', name: 'x', scope: 'organization', upload: zipped() };
    expect(refused(await member.post(`${ORG}/plugins`, wish))).toEqual([403, 'forbidden']);
    expect(refused(await viewer.get(`${ORG}/plugins`))).toEqual([403, 'forbidden']);
    expect((await member.call('DELETE', `${ORG}/plugins/${own.id}`)).status).toBe(204);
    expect(await names(member)).not.toContain('own');
  });

  it('follows the settings about who may add what from where', async () => {
    const source = { host: 'github', url: `${host.url}/open/helper` };
    const looks = () => member.post(`${ORG}/plugins/look`, source);
    const reads = () => member.post(`${ORG}/plugins/read`, zipped());
    const denied = [422, 'not_allowed_by_policy'];
    for (const [key, value, back, act] of [
      ['plugin.enabled', false, true, reads],
      ['plugin.allowedSources', ['git'], ['upload', 'git'], reads],
      ['plugin.allowedOwners', ['github/acme'], [], looks],
    ] as const) {
      await setting(key, value);
      expect(refused(await act()), key).toEqual(denied);
      await setting(key, back);
      expect((await act()).status, key).toBe(200);
    }
    await setting('plugin.allowPersonal', false);
    const wish = { from: 'upload', name: 'y', scope: 'personal', upload: zipped() };
    expect(refused(await member.post(`${ORG}/plugins`, wish))).toEqual(denied);
    await setting('plugin.allowPersonal', true);
  });

  it('writes to the audit log what was agreed to, and never what is in a file', async () => {
    const { id } = await uploaded(member, 'audited');
    await member.call('PATCH', `${ORG}/plugins/${id}`, { onByDefault: true });
    await member.call('DELETE', `${ORG}/plugins/${id}`);
    const entries = (await api.audit()).filter(({ action }) => action.startsWith('plugin.'));
    expect(entries.map(({ action }) => action)).toEqual(
      expect.arrayContaining(['plugin.create', 'plugin.update', 'plugin.remove']),
    );
    const text = JSON.stringify(entries);
    expect(text).toContain('"acknowledged"');
    expect(text).not.toContain('echo hi');
  });
});

describe('the plugins of a session', () => {
  const pluginsOf = async (id: string) =>
    (await member.get<{ items: SessionPluginView[] }>(`${ORG}/sessions/${id}/plugins`)).body.items;
  const put = (id: string, pluginIds: string[]) =>
    member.call('PUT', `${ORG}/sessions/${id}/plugins`, { pluginIds });

  it('are those chosen, or else those that are on by default, as far as the settings go', async () => {
    const usual = await uploaded(member, 'usual', { onByDefault: true });
    const chosen = await uploaded(member, 'chosen');
    const names = async (input: object) =>
      (await pluginsOf((await api.createSession(member, input)).id)).map(({ name }) => name);
    expect(await names({})).toEqual(['usual']);
    expect(await names({ pluginIds: [] })).toEqual([]);
    expect(await names({ pluginIds: [chosen.id] })).toEqual(['chosen']);
    await setting('plugin.enabled', false);
    expect(await names({})).toEqual([]);
    const { id } = await api.createSession(member, {});
    expect(refused(await put(id, [chosen.id]))).toEqual([422, 'not_allowed_by_policy']);
    await setting('plugin.enabled', true);
    expect((await put(id, [chosen.id, usual.id])).status).toBe(200);
    expect(await pluginsOf(id)).toMatchObject([
      { name: 'chosen', contents: { commands: [{ name: 'hello' }] } },
      { name: 'usual' },
    ]);
    const theirs = await uploaded(other, 'theirs');
    expect(refused(await put(id, [theirs.id]))).toEqual([404, 'not_found']);
    await member.call('PATCH', `${ORG}/plugins/${usual.id}`, { status: 'disabled' });
  });
});
