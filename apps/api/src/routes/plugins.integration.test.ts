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

describe('a server that a plugin needs', () => {
  const FAR = 'https://mcp.example.test/mcp';
  const SIGNED = { Authorization: 'Bearer ${FAR_TOKEN}' };
  const remote = (
    servers: Record<string, object> = { far: { type: 'http', url: FAR, headers: SIGNED } },
  ) => ({
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'remote', description: 'Synthetic.' }),
    '.mcp.json': JSON.stringify({ mcpServers: servers }),
  });
  const at = (url: string) => remote({ far: { url, headers: SIGNED } });
  const attempt = async (browser: TestBrowser, name: string, files = remote(), change: object = {}) => {
    const look = await browser.post<FoundPlugins>(`${ORG}/plugins/read`, zipped(files));
    const runs = look.body.items[0]?.contents?.runs;
    return browser.post<PluginView>(`${ORG}/plugins`, {
      ...{
        from: 'upload',
        name,
        scope: 'personal',
        upload: zipped(files),
        ...(runs && { acknowledge: runs }),
      },
      ...change,
    });
  };
  const add = async (...input: Parameters<typeof attempt>) => {
    const answer = await attempt(...input);
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    return answer.body;
  };
  const remove = async (browser: TestBrowser, { id }: PluginView) => {
    expect((await browser.call('DELETE', `${ORG}/plugins/${id}`)).status).toBe(204);
  };
  const connectorOf = ({ servers }: PluginView) => {
    const id = servers.find(({ place }) => place === 'connector')?.connector?.id;
    if (id === undefined) throw new Error('the plugin has no connector');
    return id;
  };
  const connect = (browser: TestBrowser, change: object) =>
    browser.post<ConnectorDetail>(`${ORG}/connectors`, {
      ...{ name: 'plain', displayName: 'Plain', scope: 'personal', transport: 'http', url: FAR },
      ...{ auth: 'bearer_token', ...change },
    });
  const connectorsOf = async (id: string) =>
    (await member.get<{ items: SessionConnectorView[] }>(`${ORG}/sessions/${id}/connectors`)).body.items;
  const pluginsOf = async (id: string) =>
    (await member.get<{ items: SessionPluginView[] }>(`${ORG}/sessions/${id}/plugins`)).body.items;
  const choose = (sessionId: string, connectorIds: string[]) =>
    member.call('PUT', `${ORG}/sessions/${sessionId}/connectors`, { connectorIds });
  const give = (sessionId: string, pluginIds: string[]) =>
    member.call('PUT', `${ORG}/sessions/${sessionId}/plugins`, { pluginIds });
  const status = async (id: string) => (await member.get(`${ORG}/connectors/${id}`)).status;
  const signIn = (id: string) =>
    member.call('PUT', `${ORG}/connectors/${id}/credential`, { credential: 'synthetic' });

  it('comes and goes with the plugin, and says what it still needs', async () => {
    const plugin = await add(member, 'bringing');
    const id = connectorOf(plugin);
    expect(plugin.servers).toMatchObject([
      {
        ...{ name: 'far', place: 'connector', url: FAR, state: 'needs_credential' },
        ...{
          connector: { name: 'bringing-far', own: true },
          reason: 'it needs a credential for "bringing far"',
        },
      },
    ]);
    expect((await member.get<ConnectorDetail>(`${ORG}/connectors/${id}`)).body).toMatchObject({
      ...{ url: FAR, scope: 'personal', auth: 'bearer_token', policy: { defaultEffect: 'ask' } },
      plugin: { id: plugin.id, name: 'bringing', server: 'far' },
    });
    const session = await api.createSession(member, { pluginIds: [plugin.id] });
    expect(await connectorsOf(session.id)).toMatchObject([
      { id, needsCredential: true, requiredBy: [{ id: plugin.id, name: 'bringing', server: 'far' }] },
    ]);
    expect(await pluginsOf(session.id)).toMatchObject([{ servers: [{ state: 'needs_credential' }] }]);
    expect((await signIn(id)).status).toBe(200);
    expect(await pluginsOf(session.id)).toMatchObject([{ servers: [{ state: 'ready', reason: null }] }]);
    expect((await give(session.id, [])).status).toBe(200);
    expect(await connectorsOf(session.id)).toEqual([]);
    const gone = (await api.audit()).filter(({ action }) => action === 'session.plugins').at(-1);
    expect(gone?.detail).toMatchObject({ revoked: [plugin.id], connectors: { granted: [], revoked: [id] } });

    await remove(member, plugin);
    expect(await status(id)).toBe(404);
    expect((await api.audit()).filter(({ action }) => action === 'connector.remove').at(-1)).toMatchObject({
      detail: { name: 'bringing-far', credentials: 1, plugin: plugin.id },
    });
  });

  it('cannot be taken away, disabled or denied as a whole, and single tools can be denied', async () => {
    const plugin = await add(member, 'locking');
    const id = connectorOf(plugin);
    const session = await api.createSession(member, { pluginIds: [plugin.id] });
    const conflict = {
      code: 'conflict',
      details: {
        reason: 'required_by_plugin',
        connector: { id, name: 'locking-far' },
        plugins: [{ id: plugin.id, name: 'locking' }],
      },
    };
    const left = await choose(session.id, []);
    expect(left.status).toBe(409);
    expect(errorOf(left.body)).toMatchObject(conflict);
    expect((await choose(session.id, [id])).status).toBe(200);
    // Naming it did not make it the person's own choice.
    await give(session.id, []);
    expect(await connectorsOf(session.id)).toEqual([]);
    // Nor can it be chosen by itself.
    expect(refused(await choose(session.id, [id]))).toEqual([422, 'connector_not_allowed']);

    const path = `${ORG}/connectors/${id}`;
    const policy = (defaultEffect: string, allowReadOnly = false) => ({
      policy: { defaultEffect, allowReadOnly, locked: false },
    });
    for (const [method, body] of [
      ['DELETE', undefined],
      ['PATCH', { status: 'disabled' }],
      ['PATCH', policy('deny')],
    ] as const) {
      const answer = await member.call(method, path, body);
      expect(errorOf(answer.body), method).toMatchObject(conflict);
    }
    for (const body of [policy('deny', true), policy('ask')]) {
      expect((await member.call('PATCH', path, body)).status).toBe(200);
    }
    const rule = { level: 'user', tool: 'erase', effect: 'deny' };
    expect((await member.call('PUT', `${path}/tool-rules`, rule)).status).toBe(200);
    await remove(member, plugin);
  });

  it('stays while another plugin needs it, and is handed over with its sign-ins', async () => {
    const [first, second] = [await add(member, 'first'), await add(member, 'second')];
    const id = connectorOf(first);
    expect(second.servers).toMatchObject([{ connector: { id, own: false } }]);
    await signIn(id);
    const session = await api.createSession(member, { pluginIds: [first.id, second.id] });
    await give(session.id, [second.id]);
    expect(await connectorsOf(session.id)).toMatchObject([{ id, requiredBy: [{ name: 'second' }] }]);
    await remove(member, first);
    expect(await connectorsOf(session.id)).toMatchObject([
      { id, needsCredential: false, plugin: { id: second.id, server: 'far' } },
    ]);
    expect((await api.audit()).filter(({ action }) => action === 'connector.hand_over')).toMatchObject([
      { detail: { plugin: second.id, from: first.id } },
    ]);
    await remove(member, second);
    expect(await status(id)).toBe(404);
  });

  it('is the connector that is there for the same address, which then is locked as well', async () => {
    const { id } = (await connect(member, { name: 'mine' })).body;
    const plugin = await add(member, 'linking');
    expect(plugin.servers).toMatchObject([{ connector: { id, name: 'mine', own: false } }]);
    const session = await api.createSession(member, { connectorIds: [id], pluginIds: [plugin.id] });
    const left = await choose(session.id, []);
    expect(errorOf(left.body).details).toMatchObject({ reason: 'required_by_plugin' });
    await give(session.id, []);
    // The person chose this one themselves.
    expect(await connectorsOf(session.id)).toMatchObject([{ id, requiredBy: [] }]);
    expect((await choose(session.id, [])).status).toBe(200);

    // It is nobody's but theirs, so they can delete it, and the plugin says what it lacks.
    await give(session.id, [plugin.id]);
    expect((await member.call('DELETE', `${ORG}/connectors/${id}`)).status).toBe(204);
    expect(await pluginsOf(session.id)).toMatchObject([{ servers: [{ state: 'missing', connector: null }] }]);
    const again = await member.call<PluginView>('PATCH', `${ORG}/plugins/${plugin.id}`, { status: 'active' });
    expect(again.body.servers).toMatchObject([{ state: 'needs_credential', connector: { own: true } }]);
    await remove(member, plugin);
  });

  it('gives way to a chosen connector with its name, and nobody can choose one afterwards', async () => {
    const plugin = await add(member, 'named');
    const { id } = (
      await connect(admin, { name: 'named-far', scope: 'organization', url: 'https://x.example.test/' })
    ).body;
    const session = await api.createSession(member, { connectorIds: [id], pluginIds: [plugin.id] });
    expect(await pluginsOf(session.id)).toMatchObject([{ servers: [{ state: 'name_taken' }] }]);
    const other = await api.createSession(member, { pluginIds: [plugin.id] });
    const both = await choose(other.id, [connectorOf(plugin), id]);
    expect([both.status, errorOf(both.body).message]).toEqual([
      409,
      'the plugin "named" needs another connector with the name "named-far"',
    ]);
    await remove(member, plugin);
  });

  it('is set up in another way by whoever manages it, and the old sign-ins are deleted', async () => {
    const plugin = await add(member, 'again', remote({ far: { url: FAR } }));
    const old = connectorOf(plugin);
    expect(plugin.servers).toMatchObject([{ state: 'needs_sign_in' }]);
    const wish = (change: object = {}) => ({
      ...{ name: 'again-far', plugin: { id: plugin.id, server: 'far', ...change } },
    });
    const twice = await connect(member, wish());
    expect(errorOf(twice.body).details).toMatchObject({ reason: 'server_has_connector' });
    const denied = { policy: { defaultEffect: 'deny', allowReadOnly: false, locked: false } };
    expect(refused(await connect(member, { ...wish({ replace: true }), ...denied }))).toEqual([
      ...[400, 'validation_failed'],
    ]);
    const made = await connect(member, wish({ replace: true }));
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect([await status(old), await status(made.body.id)]).toEqual([404, 200]);
    const moved = { ...wish({ replace: true }), url: 'https://other.example.test/' };
    expect(refused(await connect(member, moved))).toEqual([409, 'conflict']);
    expect(refused(await connect(other, wish()))).toEqual([404, 'not_found']);
    await remove(member, plugin);
  });

  it('can have an address that only a machine knows, and then the plugin is not ready', async () => {
    const plugin = await add(member, 'odd', remote({ odd: { url: 'https://mcp.example.test/${TEAM}' } }));
    expect(plugin.servers).toMatchObject([{ state: 'unsupported', connector: null }]);
    await remove(member, plugin);
  });

  it('can be a program, which needs the variables that it names', async () => {
    const files = remote({ local: { command: 'node', args: ['x.mjs'], env: { KEY: '${LOCAL_KEY}' } } });
    const plugin = await add(member, 'local', files);
    const program = { name: 'local', place: 'machine', state: 'needs_variables', variables: ['LOCAL_KEY'] };
    expect(plugin.servers).toMatchObject([program]);
    const session = await api.createSession(member, { pluginIds: [plugin.id] });
    expect(await pluginsOf(session.id)).toMatchObject([{ servers: [program] }]);
    expect(await connectorsOf(session.id)).toEqual([]);
    await remove(member, plugin);
  });

  it('is refused with the plugin where the settings do not allow it', async () => {
    const usual = await add(member, 'usual-remote', remote(), { onByDefault: true });
    const local = remote({ local: { command: 'node' } });
    const { id: kept } = await api.createSession(member, { pluginIds: [usual.id] });
    const wish = { projectId: api.acme.projectId, harness: 'fake', pluginIds: [usual.id] };
    const denied = async (answer: Promise<{ status: number; body: unknown }>, key: string) => {
      const { status: code, body } = await answer;
      expect([code, errorOf(body).code, errorOf(body).details?.['setting']]).toEqual([
        ...[422, 'not_allowed_by_policy', key],
      ]);
    };
    await setting('plugin.allowServers', false);
    await denied(attempt(member, 'x', local), 'plugin.allowServers');
    await denied(attempt(member, 'x'), 'plugin.allowServers');
    await denied(member.post(`${ORG}/sessions`, wish), 'plugin.allowServers');
    const on = { onByDefault: true };
    await denied(member.call('PATCH', `${ORG}/plugins/${usual.id}`, on), 'plugin.allowServers');
    expect(await pluginsOf((await api.createSession(member)).id)).toEqual([]);
    // A session that has it keeps it, and says why it does not work.
    expect((await give(kept, [usual.id])).status).toBe(200);
    expect(await pluginsOf(kept)).toMatchObject([{ servers: [{ state: 'not_allowed' }] }]);
    // Nothing keeps anybody from turning it off.
    const off = { onByDefault: false };
    expect((await member.call('PATCH', `${ORG}/plugins/${usual.id}`, off)).status).toBe(200);
    await setting('plugin.allowServers', true);
    await remove(member, usual);

    await setting('connector.allowPersonal', false);
    await denied(attempt(member, 'x'), 'connector.allowPersonal');
    await setting('connector.allowPersonal', true);
    await setting('connector.defaultEffect', 'deny');
    await denied(attempt(member, 'x'), 'connector.defaultEffect');
    await setting('connector.defaultEffect', 'ask');
    // Nothing of a refused plugin is left.
    const names = (await member.get<PluginList>(`${ORG}/plugins`)).body.items.map(({ name }) => name);
    expect(names).not.toContain('x');
  });

  it('of a project is one of the organization, and only sessions with the plugin have it', async () => {
    const { projectId } = api.acme;
    const plugin = await add(admin, 'of-project', remote(), { scope: 'project', projectId });
    const id = connectorOf(plugin);
    const session = await api.createSession(member, { projectId, pluginIds: [plugin.id] });
    expect(await connectorsOf(session.id)).toMatchObject([{ id, scope: 'organization' }]);
    expect(refused(await member.call('DELETE', `${ORG}/connectors/${id}`))).toEqual([403, 'forbidden']);
    // Somebody's personal plugin does not get what belongs to the project.
    const own = await add(member, 'own-remote');
    expect(own.servers).toMatchObject([{ connector: { own: true } }]);
    await remove(member, own);
    await remove(admin, plugin);
  });

  it('is not reached from a session whose creator may not use connectors, and the session says so', async () => {
    const plugin = await add(admin, 'by-default', remote(), { scope: 'organization', onByDefault: true });
    const connectorId = connectorOf(plugin);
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

    const session = await api.createSession(program);
    expect(await pluginsOf(session.id)).toMatchObject([
      { name: 'by-default', withoutConnectors: true, servers: [{ state: 'not_allowed', connector: null }] },
    ]);
    expect(await names(session.id)).toEqual([]);
    // Chosen by name it is refused.
    const wish = { projectId: api.acme.projectId, harness: 'fake', pluginIds: [plugin.id] };
    expect(refused(await program.post(`${ORG}/sessions`, wish))).toEqual([403, 'forbidden']);

    // The owner may use connectors, and gives it the plugin anew.
    await give(session.id, [plugin.id]);
    expect(await names(session.id)).toEqual([]);
    await give(session.id, []);
    await give(session.id, [plugin.id]);
    expect(await names(session.id)).toEqual(['by-default-far']);
    expect(await pluginsOf(session.id)).toMatchObject([{ withoutConnectors: false }]);

    const allowed = await token([...base, 'connector.use']);
    expect(await connectorsOf((await api.createSession(allowed)).id)).toMatchObject([{ id: connectorId }]);
    await remove(admin, plugin);
  });

  it('gets a new connector when an update has it at another address, and the credentials go', async () => {
    const source = { host: 'github', url: `${host.url}/open/remote` };
    await host.addRepository({ fullName: 'open/remote', files: remote() });
    const { commit } = (await member.post<FoundPlugins>(`${ORG}/plugins/look`, source)).body;
    const wish = { from: 'git', name: 'moving', scope: 'personal', source, commit };
    const plugin = (await member.post<PluginView>(`${ORG}/plugins`, wish)).body;
    const id = connectorOf(plugin);
    await signIn(id);
    const update = async (files: Record<string, string>) => {
      await host.commit('open/remote', files);
      const look = (await member.post<PluginUpdate>(`${ORG}/plugins/${plugin.id}/look`)).body;
      const path = `${ORG}/plugins/${plugin.id}/refresh`;
      const done = await member.post<PluginView>(path, { commit: look.commit });
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      return { ...look.remoteServers, connector: connectorOf(done.body) };
    };
    const nothing = { added: [], changed: [], removed: [] };
    expect(await update({ 'README.md': 'x' })).toEqual({ ...nothing, connector: id });
    // Under another name it is the same server, and nobody has to sign in again.
    const renamed = await update(remote({ away: { url: FAR, headers: SIGNED } }));
    expect(renamed.connector).toBe(id);
    expect((await member.get<ConnectorDetail>(`${ORG}/connectors/${id}`)).body).toMatchObject({
      ...{ needsCredential: false, plugin: { server: 'away' } },
    });
    const moved = await update(at('https://moved.example.test/mcp'));
    expect(moved.removed).toEqual([`away: ${FAR}`]);
    expect(moved.connector).not.toBe(id);
    expect(await status(id)).toBe(404);
    const { rows } = await sql<{ open: number }>`select count(*)::int as open from connector_credentials
      where connector_id = ${id} and revoked_at is null`.execute(api.db.owner);
    expect(rows).toEqual([{ open: 0 }]);
  });
});
