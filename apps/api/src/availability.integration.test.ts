import { randomUUID } from 'node:crypto';
import type { PackagesReported, StoredSessionEvent } from '@yoke/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from './testing/api.ts';
import { bootMachine, currentMachine, notifyMachine, RawRuntime } from './testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
beforeAll(async () => {
  api = await startTestApi();
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
});
afterAll(() => api.close());

async function done<T = { id: string }>(browser: TestBrowser, method: string, path: string, body?: object) {
  const answer = await browser.call<T>(method, `${ORG}${path}`, body, { 'idempotency-key': randomUUID() });
  if (answer.status >= 400) throw new Error(`${method} ${path}: ${JSON.stringify(answer.body)}`);
  return answer.body;
}

/** A session whose machine is played by the test. */
async function started(input: object = {}) {
  const session = await api.createSession(member, input);
  const { token } = await bootMachine(api, session.id);
  const client = await RawRuntime.connect(api, token, { skills: true });
  await client.next('welcome');
  /** One turn, and what the machine says about its skills. */
  const turn = async (missing?: PackagesReported['missing']) => {
    const { turnId } = await api.post(member, session.id, 'hello');
    await notifyMachine(api, await currentMachine(api, session.id));
    const start = await until(
      () => client.all('turn.start').find((frame) => frame.turnId === turnId),
      'the turn to start',
    );
    if (missing) client.event(turnId, 1, { type: 'packages.reported', missing });
    client.event(turnId, missing ? 2 : 1, { type: 'turn.completed', ok: true, denied: [] });
    await until(async () => {
      const row = await api.db.owner
        .selectFrom('turns')
        .select('status')
        .where('id', '=', turnId)
        .executeTakeFirstOrThrow();
      return row.status === 'completed';
    }, 'the turn to end');
    return start;
  };
  const news = async () =>
    (
      await api.db.owner
        .selectFrom('events')
        .select('payload')
        .where('session_id', '=', session.id)
        .where('type', '=', 'resource.changed')
        .orderBy('seq')
        .execute()
    ).map(({ payload }) => {
      const { resource, problem } = payload as Extract<StoredSessionEvent, { type: 'resource.changed' }>;
      return `${resource.kind} ${resource.name}: ${problem ? problem.reason : 'back'}`;
    });
  return { client, turn, news, sessionId: session.id };
}

it('says which connector ended its sign-in, and not which one nobody signed in to', async () => {
  const connector = (name: string) => ({
    ...{ name, displayName: name, scope: 'organization', transport: 'http', auth: 'bearer_token' },
    url: 'https://mcp.example.test/mcp',
    credentialMode: 'shared',
  });
  const { id } = await done(admin, 'POST', '/connectors', connector('tickets'));
  const { id: other } = await done(admin, 'POST', '/connectors', connector('never'));
  await done(admin, 'PUT', `/connectors/${id}/credential`, { credential: 'synthetic' });
  const { client, turn, news } = await started({ connectorIds: [id, other] });
  expect((await turn()).unavailable).toEqual([]);

  const end = (at: Date | null) =>
    api.db.owner
      .updateTable('connector_credentials')
      .set({ sign_in_required_at: at })
      .where('connector_id', '=', id)
      .execute();
  await end(new Date());
  const missing = { kind: 'connector', id, name: 'tickets', code: 'sign_in_required' };
  expect((await turn()).unavailable).toMatchObject([missing]);
  expect((await turn()).unavailable).toMatchObject([missing]);
  await end(null);
  expect(await turn()).toMatchObject({ unavailable: [], availableAgain: ['tickets'] });
  await done(admin, 'PATCH', `/connectors/${id}`, { status: 'disabled' });
  await turn();
  expect(await news()).toEqual([
    'connector tickets: its sign-in has expired',
    'connector tickets: back',
    'connector tickets: it is disabled',
  ]);
  client.drop();
});

it('believes the machine about the skills that it could not get', async () => {
  const skill = (name: string) =>
    done(member, 'POST', '/skills', {
      ...{ from: 'written', name, scope: 'personal' },
      content: { description: 'Synthetic', instructions: 'Say it.' },
    });
  const [one, two] = [await skill('one'), await skill('two')];
  const { client, turn, news } = await started({ skillIds: [one.id, two.id] });
  const reason = 'it arrived damaged';
  const first = await turn([{ kind: 'skill', name: 'one', reason }]);
  expect(first.reportPackages).toBeUndefined();
  // Only the machine knows whether it works by now, so it is asked to say that too.
  const second = await turn([{ kind: 'skill', name: 'one', reason }]);
  expect(second).toMatchObject({ reportPackages: true, unavailable: [] });
  await turn([]);
  expect((await turn()).reportPackages).toBeUndefined();
  await done(member, 'PATCH', `/skills/${two.id}`, { status: 'disabled' });
  expect((await turn()).unavailable).toMatchObject([{ kind: 'skill', name: 'two', code: 'disabled' }]);
  await done(member, 'PATCH', `/skills/${two.id}`, { status: 'active' });
  await turn();
  expect(await news()).toEqual([
    `skill one: ${reason}`,
    'skill one: back',
    'skill two: it is disabled',
    'skill two: back',
  ]);
  client.drop();
});
