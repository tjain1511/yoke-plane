import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { MachineServersView, Session, StoredSessionEvent } from '@yoke/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, notifyMachine, RawRuntime, startRuntime } from '../testing/runtime.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
const cleanups: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  api = await startTestApi();
  [admin, member, member2] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
    api.browser('member2@example.test'),
  ]);
});
afterAll(() => api.close());
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await api.db.owner.deleteFrom('settings_values').execute();
});

const at = (session: Pick<Session, 'id'>, rest: string) => `/api/v1/orgs/acme/sessions/${session.id}/${rest}`;
const eventsOf = async (session: Session): Promise<StoredSessionEvent[]> => {
  const rows = await api.db.owner
    .selectFrom('events')
    .select('payload')
    .where('session_id', '=', session.id)
    .orderBy('seq')
    .execute();
  return rows.map(({ payload }) => payload);
};
const SERVER = `import { createInterface } from 'node:readline';
const say = (id, result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') say(id, { protocolVersion: params.protocolVersion, capabilities: {}, serverInfo: {} });
  if (method === 'tools/call') say(id, { content: [{ type: 'text', text: 'from the machine' }] });
});`;

/** A session of the member on a real runtime, with a server of their own and two of the repository. */
async function start() {
  const session = await api.createSession(member);
  const { machine, token } = await bootMachine(api, session.id);
  const { stop, workdir } = await startRuntime(api, token);
  cleanups.push(stop);
  const write = async (path: string, content: string) => {
    await mkdir(dirname(join(workdir, path)), { recursive: true });
    await writeFile(join(workdir, path), content);
  };
  const stdio = { command: 'node', args: [join(workdir, 'server.mjs')] };
  await write('server.mjs', SERVER);
  await write('.yoke/harness/fake/servers.json', JSON.stringify({ mcpServers: { mine: stdio } }));
  await write('.mcp.json', JSON.stringify({ mcpServers: { theirs: stdio, others: stdio } }));
  const turn = async (text: string) => {
    const { turnId } = await api.post(member, session.id, text);
    await notifyMachine(api, machine);
    const ended = async () =>
      (await eventsOf(session)).filter((event) => 'turnId' in event && event.turnId === turnId);
    await until(async () => (await ended()).some(({ type }) => type === 'turn.completed'), 'the turn to end');
    return ended();
  };
  const view = async (browser = member) =>
    (await browser.get<MachineServersView>(at(session, 'machine-servers'))).body;
  return { session, turn, view };
}
const results = (events: StoredSessionEvent[]) =>
  events.flatMap((event) => (event.type === 'tool.completed' ? [event] : []));
const changed = (events: StoredSessionEvent[]) =>
  events.flatMap((event) => (event.type === 'servers.changed' ? [event] : []));
const states = ({ servers }: Pick<MachineServersView, 'servers'>) =>
  Object.fromEntries(servers.map(({ name, state }) => [name, state]));

describe('MCP servers of the harness on the machine', () => {
  it('are used without asking when a person added them, and offered when a repository names them', async () => {
    const { session, turn, view } = await start();
    await until(async () => (await view()).live, 'the machine to answer');
    expect(states(await view(admin))).toEqual({ mine: 'new', theirs: 'offered', others: 'offered' });
    expect((await member2.get(at(session, 'machine-servers'))).status).toBe(404);

    const first = await turn('/tool mine stamp {}');
    expect(results(first)).toMatchObject([{ ok: true, text: 'from the machine' }]);
    expect(changed(first)).toMatchObject([{ news: ['theirs', 'others'] }]);
    expect(results(await turn('/tool theirs stamp {}'))).toMatchObject([{ ok: false }]);

    const digest = (await view()).servers.find(({ name }) => name === 'theirs')?.digest ?? '';
    const enable = (browser: TestBrowser, digests = [digest], enabled = true) =>
      browser.call('PUT', at(session, 'repository-servers'), { digests, enabled });
    expect((await enable(admin)).status).toBe(403);
    expect((await enable(member2)).status).toBe(404);
    expect((await enable(member, ['0'.repeat(64)])).status).toBe(404);
    expect((await enable(member)).status).toBe(204);
    expect(states(await view())).toMatchObject({ theirs: 'new', others: 'offered' });
    const used = await turn('/tool theirs stamp {}');
    expect(results(used)).toMatchObject([{ ok: true }]);
    // Nobody has to be told of what somebody wanted.
    expect(changed(used)).toMatchObject([{ news: [] }]);

    expect((await enable(member, [digest], false)).status).toBe(204);
    expect(results(await turn('/tool theirs stamp {}'))).toMatchObject([{ ok: false }]);
    const audited = (await api.audit()).filter(({ action }) =>
      action.startsWith('session.repository_servers'),
    );
    expect(audited.map(({ detail }) => (detail as { names: string[] }).names)).toEqual([
      ['theirs'],
      ['theirs'],
    ]);
  });

  it('can be removed by the owner', async () => {
    const { session, view } = await start();
    await until(async () => (await view()).live, 'the machine to answer');
    const remove = (browser: TestBrowser, name = 'mine') =>
      browser.post(at(session, 'machine-servers/remove'), { name, origin: 'user' });
    expect((await remove(admin)).status).toBe(403);
    expect((await remove(member)).status).toBe(204);
    expect(states(await view())).toEqual({ theirs: 'offered', others: 'offered' });
    expect(await remove(member)).toMatchObject({
      status: 422,
      body: { error: { code: 'workspace_failed' } },
    });
  });

  it('are used as the settings say', async () => {
    const { session, turn, view } = await start();
    await until(async () => (await view()).live, 'the machine to answer');
    const set = async (key: string, value: unknown) => {
      const change = { scope: 'organization', changes: [{ key, value }] };
      expect((await admin.call('PUT', '/api/v1/orgs/acme/settings', change)).status).toBe(200);
    };
    await set('harness.repositoryServers', 'use');
    expect(results(await turn('/tool others stamp {}'))).toMatchObject([{ ok: true }]);
    await set('harness.repositoryServers', 'ignore');
    expect(states(await view())).toEqual({ mine: expect.any(String) as string });
    const digests = ['0'.repeat(64)];
    expect(
      await member.call('PUT', at(session, 'repository-servers'), { digests, enabled: true }),
    ).toMatchObject({
      ...{ status: 422, body: { error: { details: { setting: 'harness.repositoryServers' } } } },
    });
    await set('harness.machineServers', false);
    expect(await view()).toEqual({ supported: true, enabled: false, live: false, servers: [] });
  });

  it('are not asked about on a machine that does not run or does not know of them', async () => {
    const session = await api.createSession(member);
    const nothing = { supported: true, enabled: true, live: false, servers: [] };
    expect((await member.get(at(session, 'machine-servers'))).body).toEqual(nothing);
    const { token } = await bootMachine(api, session.id);
    const old = await RawRuntime.connect(api, token);
    cleanups.push(async () => {
      old.drop();
      await Promise.resolve();
    });
    expect((await member.get(at(session, 'machine-servers'))).body).toEqual(nothing);
  });
});
