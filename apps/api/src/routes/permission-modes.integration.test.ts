import type {
  HarnessModelsView,
  PostMessageAccepted,
  Session,
  SettingsView,
  StoredSessionEvent,
  ToolEffect,
  TurnView,
} from '@yoke/contracts';
import type { Page } from '@yoke/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';
import { bootMachine, RawRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const MODE = 'session.permissionMode';
const BUILTIN = 'tools.builtinEffect';

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
let viewer: TestBrowser;
beforeAll(async () => {
  api = await startTestApi();
  [admin, member, member2, viewer] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
    api.browser('member2@example.test'),
    api.browser('viewer@example.test'),
  ]);
});
afterAll(() => api.close());
beforeEach(() => api.db.owner.deleteFrom('settings_values').execute());

async function rule(change: object): Promise<void> {
  const answer = await admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes: [change] });
  if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
}
const pathOf = ({ id }: Session) => `${ORG}/sessions/${id}`;
const patch = <T = Session>(browser: TestBrowser, session: Session, body: object) =>
  browser.call<T>('PATCH', pathOf(session), body);
const post = <T = PostMessageAccepted>(browser: TestBrowser, session: Session, body: object = {}) =>
  browser.post<T>(`${pathOf(session)}/messages`, { body: 'hello', ...body });
const read = async (session: Session) => (await member.get<Session>(pathOf(session))).body;
const modeOfTurn = async (session: Session, id: string) =>
  (await member.get<TurnView>(`${pathOf(session)}/turns/${id}`)).body.permissionMode;
const eventsOf = async (session: Session): Promise<StoredSessionEvent[]> => {
  const rows = await api.db.owner
    .selectFrom('events')
    .select('payload')
    .where('session_id', '=', session.id)
    .orderBy('seq')
    .execute();
  return rows.map(({ payload }) => payload);
};
const changesOf = async (session: Session) =>
  (await eventsOf(session)).filter(({ type }) => type === 'session.mode_changed');
const auditOf = async () =>
  (await api.audit()).findLast(({ action }) => action === 'session.permission_mode');
const view = async (browser: TestBrowser) =>
  (await browser.get<Page<HarnessModelsView>>(`${ORG}/harness-models`)).body.items[0];

it('is auto by default, and another one when the session is created with it', async () => {
  const session = await api.createSession(member);
  expect(session.permissionMode).toBeNull();
  expect(await modeOfTurn(session, (await post(member, session)).body.turnId)).toBe('auto');
  const planning = await api.createSession(member, { permissionMode: 'plan' });
  expect(planning.permissionMode).toBe('plan');
  expect(await modeOfTurn(planning, (await post(member, planning)).body.turnId)).toBe('plan');
  expect((await view(viewer))?.modes.map(({ mode, allowed }) => [mode, allowed])).toEqual([
    ['auto', true],
    ['ask', true],
    ['plan', true],
  ]);
});

it('changes in the session and with a message, with an event and an entry in the audit log', async () => {
  const session = await api.createSession(member, { model: 'fake-deep' });
  expect((await patch(member, session, { permissionMode: 'ask' })).body).toMatchObject({
    ...{ permissionMode: 'ask', model: 'fake-deep' },
  });
  expect((await patch(member, session, { permissionMode: 'ask' })).status).toBe(200);
  const { turnId } = (await post(member, session, { permissionMode: 'plan' })).body;
  expect(await modeOfTurn(session, turnId)).toBe('plan');
  // Another model leaves the mode as it is.
  expect((await patch(member, session, { model: null })).body.permissionMode).toBe('plan');
  const changed = { v: 1, type: 'session.mode_changed', reason: 'user' };
  expect(await changesOf(session)).toEqual([
    { ...changed, permissionMode: 'ask', previous: null },
    { ...changed, permissionMode: 'plan', previous: 'ask' },
  ]);
  expect(await auditOf()).toMatchObject({
    ...{ outcome: 'ok', detail: { permissionMode: 'plan', previous: 'ask', reason: 'user' } },
  });
  const settings = await member.get<SettingsView>(`${ORG}/settings?sessionId=${session.id}`);
  expect(settings.body.settings.find(({ key }) => key === MODE)).toMatchObject({
    effective: { value: 'plan', source: 'session' },
  });
});

it('is up to those who may send messages', async () => {
  const session = await api.createSession(member);
  const change = { permissionMode: 'plan' };
  expect((await patch(viewer, session, change)).status).toBe(403);
  expect((await patch(member2, session, change)).status).toBe(404);
  expect((await member.call('PATCH', `/api/v1/orgs/globex/sessions/${session.id}`, change)).status).toBe(404);
  expect((await read(session)).permissionMode).toBeNull();
});

describe('what is not allowed', () => {
  it.each([
    {
      name: 'capped',
      change: { key: MODE, cap: ['plan', 'ask'] },
      error: { code: 'not_allowed_by_policy', details: { setting: MODE, scope: 'organization' } },
    },
    {
      name: 'locked',
      change: { key: MODE, value: 'ask', locked: true },
      error: { code: 'setting_locked', details: { setting: MODE, scope: 'organization' } },
    },
    {
      name: 'ruled out by the rule for built-in tools',
      change: { key: BUILTIN, value: 'ask' },
      error: { code: 'not_allowed_by_policy', details: { setting: BUILTIN, scope: 'organization' } },
    },
  ])('$name: refused in creation, update and message alike', async ({ change, error }) => {
    await rule(change);
    const session = await api.createSession(member);
    const { harness, projectId } = session;
    const auto = { permissionMode: 'auto' };
    for (const answer of [
      await member.post(`${ORG}/sessions`, { projectId, harness, ...auto }),
      await patch<object>(member, session, auto),
      await post<object>(member, session, auto),
    ]) {
      expect(answer).toMatchObject({ status: 422, body: { error } });
    }
    expect(await eventsOf(session)).toEqual([]);
    // Nobody chose, so the session does what comes nearest.
    expect(await modeOfTurn(session, (await post(member, session)).body.turnId)).toBe('ask');
    expect((await view(member))?.defaultMode).toBe('ask');
    expect((await view(member))?.modes[0]).toMatchObject({ mode: 'auto', allowed: false });
  });

  it('gives up a mode that is not allowed any more, and says so once', async () => {
    const session = await api.createSession(member, { permissionMode: 'auto' });
    await rule({ key: MODE, cap: ['plan', 'ask'] });
    for (const { body } of [await post(member, session), await post(member, session)]) {
      expect(await modeOfTurn(session, body.turnId)).toBe('ask');
    }
    expect(await changesOf(session)).toEqual([
      {
        ...{ v: 1, type: 'session.mode_changed', permissionMode: null, previous: 'auto' },
        reason: 'not_allowed',
      },
    ]);
    expect((await auditOf())?.detail).toMatchObject({ reason: 'not_allowed', setting: MODE });
  });

  it('keeps the rule for built-in tools that the session was created with', async () => {
    await rule({ key: BUILTIN, value: 'ask' });
    const session = await api.createSession(member);
    await rule({ key: BUILTIN, clear: true });
    expect((await patch(member, session, { permissionMode: 'auto' })).status).toBe(422);
    expect(await modeOfTurn(session, (await post(member, session)).body.turnId)).toBe('ask');
  });
});

it('sends a turn the mode it was queued with, and the rules that go with it', async () => {
  const session = await api.createSession(member, { firstMessage: 'one' });
  const { token } = await bootMachine(api, session.id);
  const runtime = await RawRuntime.connect(api, token);
  const second = (await post(member, session, { permissionMode: 'ask' })).body.turnId;
  await post(member, session, { permissionMode: 'plan' });
  const expected: [string, ToolEffect][] = [
    ['auto', 'allow'],
    ['ask', 'ask'],
    ['plan', 'allow'],
  ];
  for (const [index, [permissionMode, effect]] of expected.entries()) {
    const start = await runtime.next('turn.start', index + 1);
    expect(start).toMatchObject({ permissionMode, toolRules: [{ server: '*', tool: '*', effect }] });
    runtime.event(start.turnId, 1, { type: 'turn.completed', ok: true, denied: [] });
  }
  expect(await eventsOf(session)).toContainEqual(
    expect.objectContaining({ type: 'turn.started', turnId: second, permissionMode: 'ask' }),
  );
  runtime.drop();
});
