import {
  type AuditEntry,
  type HarnessModelsView,
  HarnessModelsView as HarnessModelsViewSchema,
  type PostMessageAccepted,
  type Session,
  type SettingKey,
  type SettingsView,
  type StoredSessionEvent,
  type TurnView,
  TurnView as TurnViewSchema,
} from '@yoke/contracts';
import type { Page } from '@yoke/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, notifyMachine, RawRuntime, startRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const DEFAULT = 'model.fake.default';
const EFFORT = 'model.fake.effort';
const ALLOWED = 'model.fake.allowed';
const NOTHING = { model: null, reasoningEffort: null };
const DEEP = { model: 'fake-deep', reasoningEffort: 'max' };

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
let viewer: TestBrowser;
beforeAll(async () => {
  api = await startTestApi({ env: { YOKE_ENABLED_HARNESSES: 'fake,claude-code,antigravity' } });
  [admin, member, member2, viewer] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
    api.browser('member2@example.test'),
    api.browser('viewer@example.test'),
  ]);
});
afterAll(() => api.close());
beforeEach(() => api.db.owner.deleteFrom('settings_values').execute());

async function set(browser: TestBrowser, scope: object, ...changes: object[]): Promise<void> {
  const answer = await browser.call('PUT', `${ORG}/settings`, { ...scope, changes });
  if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
}
const organization = { scope: 'organization' };
const pathOf = ({ id }: Session) => `${ORG}/sessions/${id}`;
const patch = <T = Session>(browser: TestBrowser, session: Session, body: object) =>
  browser.call<T>('PATCH', pathOf(session), body);
const post = <T = PostMessageAccepted>(browser: TestBrowser, session: Session, body: object) =>
  browser.post<T>(`${pathOf(session)}/messages`, { body: 'hello', ...body });
const read = async (session: Session) => (await member.get<Session>(pathOf(session))).body;
const turnOf = async (session: Session, id: string) =>
  (await member.get<TurnView>(`${pathOf(session)}/turns/${id}`)).body;
const models = async (browser: TestBrowser, query = '') =>
  (await browser.get<Page<HarnessModelsView>>(`${ORG}/harness-models${query}`)).body.items;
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
  (await eventsOf(session)).filter(({ type }) => type === 'session.model_changed');
const lastAudit = async (action: string): Promise<Pick<AuditEntry, 'action' | 'outcome' | 'detail'>> => {
  const entry = (await api.audit()).findLast((candidate) => candidate.action === action);
  if (!entry) throw new Error(`no ${action} in the audit log`);
  return entry;
};

describe('the list of models', () => {
  it('has every enabled harness', async () => {
    const items = await models(viewer);
    expect(items.map((item) => HarnessModelsViewSchema.parse(item))).toEqual(items);
    expect(items.map(({ harness }) => harness)).toEqual(['fake', 'claude-code', 'antigravity']);
    expect(items[0]).toMatchObject({ default: NOTHING, customAllowed: true });
    expect(items[1]?.models.map(({ id }) => id)).toEqual(['opus', 'fable', 'sonnet', 'haiku']);
    expect(items[2]).toMatchObject({
      ...{ testedWith: '1.6.6', customAllowed: true, defaultEfforts: ['low', 'high'] },
      images: { accepted: true },
    });
    expect(items[2]?.models[0]).toMatchObject({ id: 'gemini-helium', allowed: true });
  });

  it('says what the project and the caller do not allow or prefer', async () => {
    const { projectId } = api.acme;
    await set(admin, { scope: 'project', scopeId: projectId }, { key: ALLOWED, value: ['fake-deep'] });
    await set(member, { scope: 'user' }, { key: EFFORT, value: 'high' });
    const [fake] = await models(member, `?projectId=${projectId}`);
    expect(fake?.models.map(({ id, allowed }) => [id, allowed])).toEqual([
      ['fake-standard', false],
      ['fake-deep', true],
      ['fake-fast', false],
    ]);
    expect(fake).toMatchObject({
      ...{ customAllowed: false, default: { model: 'fake-deep', reasoningEffort: 'high' } },
    });
    // Somebody else, and without the project.
    expect((await models(member2))[0]).toMatchObject({ customAllowed: true, default: NOTHING });
  });

  it('shows nothing of another organization', async () => {
    expect((await member.get(`${ORG}/harness-models?projectId=${api.globex.projectId}`)).status).toBe(404);
    expect((await member.get('/api/v1/orgs/globex/harness-models')).status).toBe(404);
  });
});

describe('choosing', () => {
  it('takes a model when a session is created, and records it with its first turn', async () => {
    const session = await api.createSession(member, { ...DEEP, firstMessage: 'hi' });
    expect(session).toMatchObject(DEEP);
    const [first] = await eventsOf(session);
    if (first?.type !== 'message.created') throw new Error('no first message');
    const turn = await turnOf(session, first.message.turnId ?? '');
    expect(TurnViewSchema.parse(turn)).toEqual(turn);
    expect(turn).toMatchObject({ ...DEEP, status: 'queued', reportedModel: null });
    expect((await lastAudit('session.create')).detail).toMatchObject(DEEP);
    expect(await api.createSession(member)).toMatchObject(NOTHING);
  });

  it('changes it in the session, with an event and an entry in the audit log', async () => {
    const session = await api.createSession(member);
    expect((await patch(member, session, DEEP)).body).toMatchObject(DEEP);
    // `fake-fast` has no effort to keep.
    expect((await patch(member, session, { model: 'fake-fast' })).body).toMatchObject({
      ...{ model: 'fake-fast', reasoningEffort: null },
    });
    const fast = { model: 'fake-fast', reasoningEffort: null };
    // The same again is no change.
    expect((await patch(member, session, { model: 'fake-fast' })).status).toBe(200);
    expect((await patch(member, session, { title: 'Renamed' })).body).toMatchObject({
      ...{ title: 'Renamed', ...fast },
    });
    expect(await changesOf(session)).toEqual([
      { v: 1, type: 'session.model_changed', ...DEEP, previous: NOTHING, reason: 'user' },
      { v: 1, type: 'session.model_changed', ...fast, previous: DEEP, reason: 'user' },
    ]);
    const updates = (await eventsOf(session)).filter(({ type }) => type === 'session.updated');
    expect(updates.at(1)).toMatchObject({ session: fast });
    expect(await lastAudit('session.model')).toMatchObject({
      ...{ outcome: 'ok', detail: { ...fast, previous: DEEP, reason: 'user' } },
    });
  });

  it('changes it with a message, for that turn and the ones after it', async () => {
    const session = await api.createSession(member);
    const before = (await post(member, session, {})).body.turnId;
    const changed = (await post(member, session, DEEP)).body.turnId;
    const after = (await post(member, session, {})).body.turnId;
    expect(await turnOf(session, before)).toMatchObject(NOTHING);
    expect(await turnOf(session, changed)).toMatchObject(DEEP);
    expect(await turnOf(session, after)).toMatchObject(DEEP);
    expect((await eventsOf(session)).map(({ type }) => type)).toEqual([
      'message.created',
      'session.model_changed',
      'session.updated',
      'message.created',
      'message.created',
    ]);
    await post(member, session, { model: null, reasoningEffort: null });
    expect(await read(session)).toMatchObject(NOTHING);
  });

  it('is up to those who may send messages', async () => {
    const session = await api.createSession(member);
    expect((await patch(viewer, session, DEEP)).status).toBe(403);
    expect((await patch(member2, session, DEEP)).status).toBe(404);
    expect((await member2.get(`${pathOf(session)}/turns/${session.id}`)).status).toBe(404);
    expect((await member.call('PATCH', `/api/v1/orgs/globex/sessions/${session.id}`, DEEP)).status).toBe(404);
    expect(await read(session)).toMatchObject(NOTHING);

    const turnId = (await post(member, session, {})).body.turnId;
    const other = await api.createSession(member);
    expect((await member.get(`${pathOf(other)}/turns/${turnId}`)).status).toBe(404);
  });
});

describe('what is not allowed', () => {
  /** The same answer wherever somebody asks for it. */
  async function refusals(session: Session, choice: object) {
    const { harness, projectId } = session;
    const answers = [
      await member.post(`${ORG}/sessions`, { projectId, harness, ...choice }),
      await patch<{ error?: object }>(member, session, choice),
      await post<{ error?: object }>(member, session, choice),
    ];
    return answers.map(({ status, body }) => ({ status, error: 'error' in body ? body.error : undefined }));
  }

  it('refuses it in creation, update and message alike', async () => {
    const session = await api.createSession(member);
    const expectAll = async (choice: object, status: number, error: object) => {
      for (const refusal of await refusals(session, choice)) expect(refusal).toMatchObject({ status, error });
    };
    await expectAll({ model: '--help' }, 400, { code: 'validation_failed' });
    await expectAll({ model: 'fake-fast', reasoningEffort: 'low' }, 422, { code: 'model_not_available' });

    await set(admin, organization, { key: ALLOWED, value: ['fake-deep'] });
    const byList = { setting: ALLOWED, scope: 'organization' };
    await expectAll({ model: 'fake-fast' }, 422, { code: 'not_allowed_by_policy', details: byList });

    await set(admin, organization, { key: ALLOWED, clear: true }, { key: 'model.allowCustom', value: false });
    const byCustom = { setting: 'model.allowCustom', scope: 'organization' };
    await expectAll({ model: 'my-own' }, 422, { code: 'not_allowed_by_policy', details: byCustom });

    await set(admin, organization, { key: DEFAULT, value: 'fake-deep', locked: true });
    const byLock = { setting: DEFAULT, scope: 'organization' };
    await expectAll({ model: 'fake-fast' }, 422, { code: 'setting_locked', details: byLock });

    expect(await read(session)).toMatchObject(NOTHING);
    expect(await eventsOf(session)).toEqual([]);
  });

  it('holds Antigravity to its own settings and the efforts of its models', async () => {
    const ask = (model: string, reasoningEffort: string) =>
      member.post(`${ORG}/sessions`, {
        ...{ projectId: api.acme.projectId, harness: 'antigravity', model, reasoningEffort },
      });
    const max = await ask('gemini-helium', 'max');
    expect({ status: max.status, code: max.body.error.code }).toEqual({
      ...{ status: 422, code: 'model_not_available' },
    });
    await set(admin, organization, { key: 'model.antigravity.allowed', value: ['gemini-4-hydrogen'] });
    const helium = await ask('gemini-helium', 'high');
    expect({ status: helium.status, code: helium.body.error.code }).toEqual({
      ...{ status: 422, code: 'not_allowed_by_policy' },
    });
  });

  it('falls back to the default when the settings changed since, and says so once', async () => {
    const session = await api.createSession(member, DEEP);
    await set(admin, organization, { key: ALLOWED, value: ['fake-fast'] });
    const first = (await post(member, session, {})).body.turnId;
    const second = (await post(member, session, {})).body.turnId;
    for (const id of [first, second]) {
      expect(await turnOf(session, id)).toMatchObject({ model: 'fake-fast', reasoningEffort: null });
    }
    expect(await changesOf(session)).toEqual([
      { v: 1, type: 'session.model_changed', ...NOTHING, previous: DEEP, reason: 'not_allowed' },
    ]);
    expect((await lastAudit('session.model')).detail).toMatchObject({
      ...{ reason: 'not_allowed', setting: ALLOWED },
    });
  });

  it('refuses a message when the settings leave no model at all', async () => {
    const session = await api.createSession(member);
    await set(
      admin,
      organization,
      { key: ALLOWED, value: ['gone'] },
      { key: 'model.allowCustom', value: false },
    );
    expect(await post<object>(member, session, {})).toMatchObject({
      ...{ status: 422, body: { error: { code: 'not_allowed_by_policy' } } },
    });
  });
});

it('follows the settings of the owner until the session chooses, and shows which decided', async () => {
  await set(admin, organization, { key: DEFAULT, value: 'fake-fast' });
  const session = await api.createSession(member);
  await set(member, { scope: 'user' }, { key: DEFAULT, value: 'fake-deep' });
  const { turnId } = (await post(member, session, {})).body;
  expect(await turnOf(session, turnId)).toMatchObject({ model: 'fake-deep' });
  const shown = async (key: SettingKey) => {
    const { body } = await member.get<SettingsView>(`${ORG}/settings?sessionId=${session.id}`);
    return body.settings.find((setting) => setting.key === key);
  };
  expect(await shown(DEFAULT)).toMatchObject({
    effective: { value: 'fake-deep', source: 'user' },
    own: null,
  });
  await patch(member, session, { model: 'fake-standard', reasoningEffort: 'low' });
  expect(await shown(DEFAULT)).toMatchObject({
    ...{ effective: { value: 'fake-standard', source: 'session' }, own: { value: 'fake-standard' } },
  });
  expect(await shown(EFFORT)).toMatchObject({ effective: { value: 'low', source: 'session' } });
});

describe('with a runtime', () => {
  it('sends each turn what it was queued with, whatever is chosen meanwhile', async () => {
    const session = await api.createSession(member, { firstMessage: 'one' });
    const { machine, token } = await bootMachine(api, session.id);
    const runtime = await RawRuntime.connect(api, token);
    const first = await runtime.next('turn.start');
    expect(first).toMatchObject(NOTHING);
    const second = (await post(member, session, DEEP)).body.turnId;
    await patch(member, session, { model: 'fake-fast' });
    runtime.event(first.turnId, 1, { type: 'model.reported', model: 'fake-standard-2' });
    runtime.event(first.turnId, 2, { type: 'turn.completed', ok: true, denied: [] });
    expect(await runtime.next('turn.start', 2)).toMatchObject({ turnId: second, ...DEEP });
    expect(await turnOf(session, first.turnId)).toMatchObject({
      ...{ ...NOTHING, status: 'completed', reportedModel: 'fake-standard-2' },
    });
    const events = await eventsOf(session);
    expect(events).toContainEqual({
      ...{ v: 1, type: 'turn.started', turnId: first.turnId, ...NOTHING, permissionMode: 'auto' },
    });
    expect(events).toContainEqual({
      ...{ v: 1, type: 'turn.model', turnId: first.turnId, reportedModel: 'fake-standard-2' },
    });
    expect(machine.generation).toBe(1);
    runtime.drop();
  });

  it('switches between two turns of one conversation, which remembers', async () => {
    const session = await api.createSession(member, { firstMessage: '/remember colour=teal\n/model' });
    const { machine, token } = await bootMachine(api, session.id);
    const { stop } = await startRuntime(api, token);
    const answers = async (turnId: string) => {
      // As the worker does for a new message.
      await notifyMachine(api, machine);
      await until(async () => (await turnOf(session, turnId)).status === 'completed', 'the turn to complete');
      return (await eventsOf(session)).flatMap((event) =>
        event.type === 'message.completed' && event.turnId === turnId ? [event.message.body] : [],
      );
    };
    const [created] = await eventsOf(session);
    const first = created?.type === 'message.created' ? (created.message.turnId ?? '') : '';
    expect(await answers(first)).toEqual(['Model: default, effort: default']);
    const recall = (await post(member, session, { ...DEEP, body: '/recall colour' })).body.turnId;
    expect(await answers(recall)).toEqual(['teal']);
    const which = (await post(member, session, { body: '/model' })).body.turnId;
    expect(await answers(which)).toEqual(['Model: fake-deep, effort: max']);
    expect(await turnOf(session, which)).toMatchObject({ ...DEEP, reportedModel: 'fake-deep' });
    await stop();
  });
});
