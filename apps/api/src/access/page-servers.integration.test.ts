import type { AccessGrant, AccessState, ErrorEnvelope } from '@yoke/contracts';
import type { Machine } from '@yoke/db';
import { SERVER_GRACE_SECONDS } from '@yoke/domain';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, currentMachine, mintToken, moveMachine, RawRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
const runtimes: RawRuntime[] = [];

beforeAll(async () => {
  api = await startTestApi({
    env: { YOKE_PLATFORM_ADMINS: 'admin@example.test', YOKE_PORTS_URL: 'http://ports.localhost:8080' },
    // The clock of the test stands still, so the sweep notices that time has passed.
    timings: { accessSweepMs: 50 },
  });
  [admin, member] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
  ]);
  const changes = [{ key: 'access.publicPortsEnabled', value: true }];
  const allowed = await admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes });
  expect(allowed.status).toBe(200);
});
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.drop();
});
afterAll(() => api.close());

async function connect(token: string): Promise<RawRuntime> {
  const runtime = await RawRuntime.connect(api, token, { access: ['port'] });
  runtimes.push(runtime);
  await runtime.next('welcome');
  return runtime;
}

/** A session whose machine says what the test wants it to say. */
async function setUp() {
  const { id } = await api.createSession(member);
  const { machine, token } = await bootMachine(api, id);
  const path = `${ORG}/sessions/${id}`;
  const state = async () => (await member.get<AccessState>(`${path}/access`)).body;
  let runtime = await connect(token);
  const say = async (...ports: number[]) => {
    const listening = ports.map((port) => ({ port, process: 'node' }));
    runtime.send({ type: 'machine.report', listening, directory: '/work' });
    await until(async () => {
      const known = (await currentMachine(api, id)).listening.map(({ port }) => port);
      return known.join() === ports.join();
    }, `the machine to listen on ${ports.join()}`);
  };
  const open = (body: object) =>
    member.call<AccessGrant & ErrorEnvelope>('POST', `${path}/pages`, { port: 3000, ...body });
  const pages = async () => (await state()).grants.filter(({ kind }) => kind === 'page');
  const share = (grantId: string, isPublic = true) =>
    member.call<AccessGrant>('PATCH', `${path}/pages/${grantId}`, { public: isPublic });
  const reconnect = async (running: Machine) => {
    runtime = await connect(await mintToken(api, running));
  };
  return { id, machine, path, state, say, open, pages, share, reconnect };
}

const auditOf = async (grantId: string) =>
  (await api.audit())
    .filter(({ detail }) => (detail as { grantId?: string }).grantId === grantId)
    .map(({ action, detail }) => [action, (detail as { reason?: string }).reason]);
/** Long enough for several sweeps. */
const sweeps = () => new Promise((resolve) => setTimeout(resolve, 300));

describe('a page that was opened for a server', () => {
  it('waits for it, and is the same page when it is back in time', async () => {
    const { say, open, pages, share } = await setUp();
    await say(3000);
    const { body: page } = await open({ followsServer: true });
    expect(page).toMatchObject({ followsServer: true, listens: true });
    expect((await share(page.id)).status).toBe(200);
    await say();
    expect(await pages()).toMatchObject([{ id: page.id, listens: false, public: true }]);
    api.clock.advance(SERVER_GRACE_SECONDS - 1);
    await sweeps();
    await say(3000);
    api.clock.advance(SERVER_GRACE_SECONDS);
    await sweeps();
    expect(await pages()).toMatchObject([
      { id: page.id, address: page.address, listens: true, public: true },
    ]);
    // The patience starts again each time.
    await say();
    api.clock.advance(SERVER_GRACE_SECONDS - 1);
    await sweeps();
    expect(await pages()).toHaveLength(1);
  });

  it('ends without it, and comes back private at the same address', async () => {
    const { say, open, pages, share, state } = await setUp();
    await say(3000, 4000);
    const { body: page } = await open({ followsServer: true });
    await share(page.id);
    await say(4000);
    api.clock.advance(SERVER_GRACE_SECONDS);
    await until(async () => (await pages()).length === 0, 'the page to end');
    expect(await auditOf(page.id)).toContainEqual(['access.ended', 'server_stopped']);
    await say(3000, 4000);
    expect((await state()).listening.map(({ port }) => port)).toEqual([3000, 4000]);
    expect(await pages()).toEqual([]);
    const { body: next } = await open({ followsServer: true });
    expect(next).toMatchObject({ address: page.address, public: false });
  });

  it('ends also when the server went before the page was there', async () => {
    const { say, open, pages } = await setUp();
    await say(4000);
    expect((await open({ followsServer: true })).body.listens).toBe(false);
    api.clock.advance(SERVER_GRACE_SECONDS);
    await until(async () => (await pages()).length === 0, 'the page to end');
  });

  it('stays closed when a person closed it, while the server goes on', async () => {
    const { say, open, pages, path, state } = await setUp();
    await say(3000);
    const { body: page } = await open({ followsServer: true });
    await member.call('DELETE', `${path}/access/${page.id}`);
    await say(3000, 4000);
    await sweeps();
    expect(await pages()).toEqual([]);
    expect((await state()).listening).toContainEqual({ port: 3000, process: 'node' });
    expect(await auditOf(page.id)).toContainEqual(['access.ended', 'ended_by_user']);
  });
});

describe('a page that somebody opened by its number', () => {
  it('stays without a server, and says so', async () => {
    const { say, open, pages } = await setUp();
    await say(4000);
    const { body: page } = await open({});
    expect(page).toMatchObject({ followsServer: false, listens: false });
    await say(3000, 4000);
    expect((await pages())[0]?.listens).toBe(true);
    await say(4000);
    api.clock.advance(SERVER_GRACE_SECONDS * 10);
    await sweeps();
    expect(await pages()).toMatchObject([{ id: page.id, listens: false, endedAt: null }]);
  });

  it('is not public for whatever listens there next', async () => {
    const { say, open, pages, share } = await setUp();
    await say(3000);
    const { body: page } = await open({ public: true });
    expect(page.public).toBe(true);
    await say();
    api.clock.advance(SERVER_GRACE_SECONDS);
    await until(async () => (await pages())[0]?.public === false, 'the page to be private');
    expect(await auditOf(page.id)).toContainEqual(['access.made_private', 'server_stopped']);
    expect((await share(page.id)).status).toBe(409);
    await say(3000);
    await sweeps();
    expect(await pages()).toMatchObject([{ id: page.id, listens: true, public: false }]);
    expect((await share(page.id)).body.public).toBe(true);
  });

  it('can be public before anything was seen there', async () => {
    const { say, open, pages } = await setUp();
    await say(4000);
    const { body: page } = await open({ public: true });
    api.clock.advance(SERVER_GRACE_SECONDS);
    await sweeps();
    expect(await pages()).toMatchObject([{ id: page.id, public: true }]);
  });
});

it('nothing of before a pause is there after it, but what still listens', async () => {
  const { id, machine, say, open, pages, state, reconnect } = await setUp();
  await say(3000, 4000);
  await open({ followsServer: true });
  await open({ port: 4000 });
  const running = await currentMachine(api, id);
  expect(running.id).toBe(machine.id);
  const paused = await moveMachine(api, running, ['idle_deadline', 'paused']);
  await until(async () => (await pages()).length === 0, 'the pages to end');
  expect((await state()).listening).toEqual([]);
  const resuming = await moveMachine(api, paused, ['wake']);
  for (const runtime of runtimes.splice(0)) runtime.drop();
  await reconnect(resuming);
  // Before its first report.
  expect((await state()).listening).toEqual([]);
  await say(4000);
  expect((await state()).listening.map(({ port }) => port)).toEqual([4000]);
  expect(await pages()).toEqual([]);
});
