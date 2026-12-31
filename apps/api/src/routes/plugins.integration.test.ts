import { randomUUID } from 'node:crypto';
import type {
  ConnectorDetail,
  CreatedApiToken,
  ErrorEnvelope,
  FoundPlugins,
  PluginFileView,
  PluginList,
  PluginUpdate,
  PluginView,
  SessionConnectorView,
  SessionPluginView,
} from '@yoke/contracts';
import { type GitHostFixture, startGitHostFixture } from '@yoke/testing/git-host';
import { sql } from 'kysely';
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
    const nothing = { added: [], changed: [], removed: [] };
    expect(update).toMatchObject({
      ...{ changed: true, hooks: nothing, servers: nothing, parts: nothing },
      scripts: { ...nothing, changed: ['hooks/start.sh'] },
    });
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

describe('a server of a plugin with an address', () => {
  const FAR = 'https://mcp.example.test/mcp';
  const remote = (url = FAR) => ({
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'remote', description: 'Synthetic.' }),
    '.mcp.json': JSON.stringify({
      mcpServers: { far: { type: 'http', url }, odd: { url: 'https://mcp.example.test/${TEAM}' } },
    }),
  });
  const add = async (browser: TestBrowser, name: string, scope: object = { scope: 'personal' }) => {
    const answer = await browser.post<PluginView>(`${ORG}/plugins`, {
      ...{ from: 'upload', name, upload: zipped(remote()), ...scope },
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    return answer.body;
  };
  const connect = (browser: TestBrowser, { id, name }: PluginView, change: object = {}) =>
    browser.post<ConnectorDetail>(`${ORG}/connectors`, {
      ...{ name: `${name}-far`, displayName: 'Far', scope: 'personal', transport: 'http', url: FAR },
      ...{ auth: 'bearer_token', plugin: { id, server: 'far' }, ...change },
    });
  const connectorsOf = async (id: string) =>
    (await member.get<{ items: SessionConnectorView[] }>(`${ORG}/sessions/${id}/connectors`)).body.items;
  const status = async (id: string) => (await member.get(`${ORG}/connectors/${id}`)).status;

  it('becomes a connector that a session has with the plugin, and never by itself', async () => {
    const plugin = await add(member, 'personal-remote');
    const created = await connect(member, plugin);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const { id } = created.body;
    expect(created.body).toMatchObject({
      ...{ url: FAR, needsCredential: true, policy: { defaultEffect: 'ask' } },
      plugin: { id: plugin.id, name: 'personal-remote', server: 'far' },
    });
    expect(refused(await connect(member, plugin, { name: 'again' }))).toEqual([409, 'conflict']);

    const session = await api.createSession(member, { pluginIds: [plugin.id] });
    expect(await connectorsOf(session.id)).toMatchObject([
      { id, needsCredential: true, plugin: { name: 'personal-remote' } },
    ]);
    const put = (sessionId: string, connectorIds: string[]) =>
      member.call('PUT', `${ORG}/sessions/${sessionId}/connectors`, { connectorIds });
    // Somebody sends back what they read, or leaves it out: it stays either way.
    for (const ids of [[id], []]) {
      expect((await put(session.id, ids)).status).toBe(200);
      expect(await connectorsOf(session.id)).toHaveLength(1);
    }
    const { id: without } = await api.createSession(member, { pluginIds: [] });
    expect(refused(await put(without, [id]))).toEqual([422, 'connector_not_allowed']);
    await member.call('PUT', `${ORG}/sessions/${session.id}/plugins`, { pluginIds: [] });
    expect(await connectorsOf(session.id)).toEqual([]);

    expect((await member.call('DELETE', `${ORG}/plugins/${plugin.id}`)).status).toBe(204);
    expect(await status(id)).toBe(404);
    expect((await api.audit()).filter(({ action }) => action === 'connector.remove')).toMatchObject([
      { detail: { name: 'personal-remote-far', credentials: 0, plugin: plugin.id } },
    ]);
  });

  it('is only at the address of the plugin, in its scope, and as far as the settings go', async () => {
    const plugin = await add(member, 'checked');
    const attempt = async (change: object, browser = member) =>
      refused(await connect(browser, plugin, change));
    expect(await attempt({ url: 'https://other.example.test/' })).toEqual([409, 'conflict']);
    const server = (name: string) => ({ plugin: { id: plugin.id, server: name } });
    expect(await attempt(server('none'))).toEqual([404, 'not_found']);
    expect(await attempt({ ...server('odd'), url: 'https://mcp.example.test/${TEAM}' })).toEqual([
      ...[422, 'connector_not_allowed'],
    ]);
    expect(await attempt({}, other)).toEqual([404, 'not_found']);
    await setting('plugin.allowServers', false);
    expect(await attempt({})).toEqual([422, 'not_allowed_by_policy']);
    await setting('plugin.allowServers', true);
    expect((await connect(member, plugin)).status).toBe(201);
  });

  it('of a project needs an administrator, who adds it for the organization', async () => {
    const { projectId } = api.acme;
    const plugin = await add(admin, 'of-project', { scope: 'project', projectId });
    expect(refused(await connect(member, plugin))).toEqual([400, 'validation_failed']);
    const shared = { scope: 'organization' };
    expect(refused(await connect(member, plugin, shared))).toEqual([403, 'forbidden']);
    const created = await connect(admin, plugin, shared);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const { id } = await api.createSession(member, { projectId, pluginIds: [plugin.id] });
    expect(await connectorsOf(id)).toMatchObject([{ id: created.body.id, scope: 'organization' }]);
  });

  it('is not reached from a session whose creator may not use connectors, and the session says so', async () => {
    const plugin = await add(admin, 'by-default', { scope: 'organization', onByDefault: true });
    const late = await add(admin, 'late', { scope: 'organization' });
    const shared = { scope: 'organization' };
    const { id: connectorId } = (await connect(admin, plugin, shared)).body;
    const token = async (scopes: string[]) => {
      const { organizationId } = api.acme;
      const wish = { organizationId, name: scopes.join(), scopes };
      const { status: created, body } = await member.post<CreatedApiToken>('/api/v1/me/tokens', wish);
      expect(created, JSON.stringify(body)).toBe(201);
      return api.program(body.token);
    };
    const base = ['session.create', 'session.read_own', 'plugin.use'];
    const program = await token(base);
    const names = async (id: string) => (await connectorsOf(id)).map(({ name }) => name);
    const pluginsOf = async (id: string) =>
      (await member.get<{ items: SessionPluginView[] }>(`${ORG}/sessions/${id}/plugins`)).body.items;

    const session = await api.createSession(program);
    expect(await pluginsOf(session.id)).toMatchObject([{ name: 'by-default', withoutConnectors: true }]);
    expect(await names(session.id)).toEqual([]);
    // Nor when the connector is added after somebody chose the plugin.
    const other = await api.createSession(program, { pluginIds: [late.id] });
    expect((await connect(admin, late, shared)).status).toBe(201);
    expect(await names(other.id)).toEqual([]);
    // Chosen by name it is refused.
    const wish = { projectId: api.acme.projectId, harness: 'fake', pluginIds: [plugin.id] };
    expect(refused(await program.post(`${ORG}/sessions`, wish))).toEqual([403, 'forbidden']);

    // The owner may use connectors, and gives it the plugin anew.
    const put = (pluginIds: string[]) =>
      member.call('PUT', `${ORG}/sessions/${session.id}/plugins`, { pluginIds });
    await put([plugin.id]);
    expect(await names(session.id)).toEqual([]);
    await put([]);
    await put([plugin.id]);
    expect(await names(session.id)).toEqual(['by-default-far']);
    expect(await pluginsOf(session.id)).toMatchObject([{ withoutConnectors: false }]);

    const allowed = await token([...base, 'connector.use']);
    expect(await connectorsOf((await api.createSession(allowed)).id)).toMatchObject([{ id: connectorId }]);
    await admin.call('PATCH', `${ORG}/plugins/${plugin.id}`, { onByDefault: false });
  });

  it('loses its connector and the credentials when an update has it at another address', async () => {
    const source = { host: 'github', url: `${host.url}/open/remote` };
    await host.addRepository({ fullName: 'open/remote', files: remote() });
    const { commit } = (await member.post<FoundPlugins>(`${ORG}/plugins/look`, source)).body;
    const wish = { from: 'git', name: 'moving', scope: 'personal', source, commit };
    const plugin = (await member.post<PluginView>(`${ORG}/plugins`, wish)).body;
    const { id } = (await connect(member, plugin)).body;
    await member.call('PUT', `${ORG}/connectors/${id}/credential`, { credential: 'synthetic' });
    const update = async (files: Record<string, string>) => {
      await host.commit('open/remote', files);
      const look = (await member.post<PluginUpdate>(`${ORG}/plugins/${plugin.id}/look`)).body;
      const done = await member.post(`${ORG}/plugins/${plugin.id}/refresh`, { commit: look.commit });
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      return look.remoteServers;
    };
    expect(await update({ 'README.md': 'x' })).toEqual({ added: [], changed: [], removed: [] });
    expect(await status(id)).toBe(200);
    const moved = 'https://moved.example.test/mcp';
    expect(await update(remote(moved))).toMatchObject({
      ...{ added: [`far: ${moved}`], removed: [`far: ${FAR}`] },
    });
    expect(await status(id)).toBe(404);
    const { rows } = await sql<{ open: number }>`select count(*)::int as open from connector_credentials
      where connector_id = ${id} and revoked_at is null`.execute(api.db.owner);
    expect(rows).toEqual([{ open: 0 }]);
    expect((await connect(member, plugin, { url: moved })).status).toBe(201);
  });
});
