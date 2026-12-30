import type {
  AuditEntry,
  SessionDefaults,
  HarnessView,
  Me,
  Session,
  SettingKey,
  SettingsHistoryEntry,
  SettingsPreview,
  SettingsView,
} from '@yoke/contracts';
import { SettingsView as SettingsViewSchema } from '@yoke/contracts';
import type { Page } from '@yoke/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';

const ORG = '/api/v1/orgs/acme';
const PLATFORM = '/api/v1/platform/settings';
const IDLE = 'session.idleTimeoutSeconds';
const LIFETIME = 'session.maxLifetimeSeconds';
const EFFECT = 'tools.builtinEffect';

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
let viewer: TestBrowser;
beforeAll(async () => {
  api = await startTestApi({ env: { YOKE_PLATFORM_ADMINS: 'Admin@example.test, ops@example.test' } });
  [admin, member, member2, viewer] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
    api.browser('member2@example.test'),
    api.browser('viewer@example.test'),
  ]);
});
afterAll(() => api.close());
beforeEach(async () => {
  for (const table of ['settings_values', 'settings_changes', 'sessions'] as const) {
    if (table === 'sessions') await api.db.owner.updateTable(table).set({ status: 'archived' }).execute();
    else await api.db.owner.deleteFrom(table).execute();
  }
});

const put = <T = SettingsView>(browser: TestBrowser, scope: object, ...changes: object[]) =>
  browser.call<T>('PUT', `${ORG}/settings`, { ...scope, changes });
const organization = { scope: 'organization' };
const project = () => ({ scope: 'project', scopeId: api.acme.projectId });
const own = { scope: 'user' };
/** Applies changes that have to work. */
const set = async (browser: TestBrowser, scope: object, ...changes: object[]) => {
  const answer = await put(browser, scope, ...changes);
  if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
  return answer.body;
};
const refusal = async (browser: TestBrowser, scope: object, change: object) => {
  const { status, body } = await put<{ error?: { code: string; details?: object } }>(browser, scope, change);
  return { status, code: body.error?.code, details: body.error?.details };
};
const setting = ({ settings }: SettingsView, key: SettingKey) => {
  const found = settings.find((candidate) => candidate.key === key);
  if (!found) throw new Error(`no ${key}`);
  return found;
};
const history = async (browser: TestBrowser, query = '') =>
  (await browser.get<Page<SettingsHistoryEntry>>(`${ORG}/settings/history${query}`)).body.items;

describe('reading settings', () => {
  it('shows what applies, where it comes from and who may change it', async () => {
    await set(admin, organization, { key: IDLE, value: 600, locked: true }, { key: LIFETIME, cap: 7200 });
    const { status, body } = await member.get<SettingsView>(`${ORG}/settings`);
    expect(status).toBe(200);
    expect(SettingsViewSchema.parse(body)).toEqual(body);
    expect(body).toMatchObject({ scope: 'organization', scopeId: api.acme.organizationId });
    expect(setting(body, IDLE)).toMatchObject({
      title: 'Idle timeout',
      effective: { value: 600, source: 'organization', lockedBy: 'organization' },
      inherited: { value: 900, source: 'platform' },
      own: { value: 600, locked: true },
      editable: false,
    });
    expect(setting((await admin.get<SettingsView>(`${ORG}/settings`)).body, IDLE).editable).toBe(true);

    const mine = (await member.get<SettingsView>(`${ORG}/settings?userId=me`)).body;
    expect(mine.scope).toBe('user');
    expect(setting(mine, IDLE)).toMatchObject({ editable: false, own: null, inherited: { value: 600 } });
    expect(setting(mine, LIFETIME)).toMatchObject({
      editable: true,
      effective: { value: 7200, capped: true, cap: 7200, cappedBy: 'organization' },
    });
    const there = await viewer.get<SettingsView>(`${ORG}/settings?projectId=${api.acme.projectId}`);
    expect(there.body.scope).toBe('project');
    expect((await member.get(`${ORG}/settings?projectId=${api.globex.projectId}`)).status).toBe(404);
    expect((await member.get('/api/v1/orgs/globex/settings')).status).toBe(404);
    expect((await member.get(`${ORG}/settings?userId=${api.acme.userId}`)).status).toBe(400);
  });

  it('shows a session with the values it was created with', async () => {
    const session = await api.createSession(member, { idleTimeoutSeconds: 120 });
    await set(admin, organization, { key: LIFETIME, value: 3600, locked: true });
    const path = `${ORG}/settings?sessionId=${session.id}`;
    const { body } = await member.get<SettingsView>(path);
    expect(setting(body, IDLE)).toMatchObject({
      effective: { value: 120, source: 'session' },
      own: { value: 120 },
      editable: false,
    });
    expect(setting(body, LIFETIME)).toMatchObject({
      effective: { value: 604_800, source: 'platform' },
      inherited: { value: 3600, source: 'organization' },
    });
    expect((await member2.get(path)).status).toBe(404);
  });
});

describe('who may change what', () => {
  it.each<[string, () => TestBrowser, () => object, number]>([
    ['an admin, the organization', () => admin, () => organization, 200],
    ['an admin, a project', () => admin, project, 200],
    ['an admin, themselves', () => admin, () => own, 200],
    ['a member, the organization', () => member, () => organization, 403],
    ['a member, a project', () => member, project, 403],
    ['a member, themselves', () => member, () => own, 200],
    ['a member, somebody else', () => member, () => ({ ...own, scopeId: api.acme.userId }), 403],
    ['an admin, somebody else', () => admin, () => ({ ...own, scopeId: crypto.randomUUID() }), 403],
    ['a viewer, themselves', () => viewer, () => own, 403],
    ["another tenant's project", () => admin, () => ({ ...project(), scopeId: api.globex.projectId }), 404],
    ['one session', () => admin, () => ({ scope: 'session', scopeId: crypto.randomUUID() }), 400],
    ['the platform', () => admin, () => ({ scope: 'platform' }), 400],
  ])('%s', async (_name, browser, scope, status) => {
    const change = { key: IDLE, value: 60 };
    expect((await put(browser(), scope(), change)).status).toBe(status);
    const stored = await api.db.owner.selectFrom('settings_values').selectAll().execute();
    expect(stored).toHaveLength(status === 200 ? 1 : 0);
    // A preview needs the same right, and never stores anything.
    const preview = await browser().post(`${ORG}/settings/preview`, { ...scope(), changes: [change] });
    expect(preview.status).toBe(status);
  });

  it('never lets anybody widen their own limits', async () => {
    await set(
      admin,
      organization,
      { key: IDLE, value: 600, cap: 1200 },
      { key: EFFECT, value: 'deny', locked: true },
    );
    expect(await refusal(member, own, { key: IDLE, value: 1201 })).toEqual({
      status: 422,
      code: 'not_allowed_by_policy',
      details: { setting: IDLE, reason: 'over_cap', scope: 'organization', cap: 1200 },
    });
    expect(await refusal(member, own, { key: EFFECT, value: 'allow' })).toEqual({
      status: 422,
      code: 'setting_locked',
      details: { setting: EFFECT, reason: 'locked', scope: 'organization' },
    });
    expect((await refusal(admin, project(), { key: EFFECT, value: 'ask' })).code).toBe('setting_locked');
    expect((await refusal(member, own, { key: 'harness.enabled', value: ['codex'] })).code).toBe(
      'validation_failed',
    );
    expect((await refusal(admin, organization, { key: 'harness.enabled', value: ['codex'] })).code).toBe(
      'not_allowed_by_policy',
    );
    const denied = (await admin.get<Page<AuditEntry>>(`${ORG}/audit?limit=1`)).body.items[0];
    expect(denied).toMatchObject({
      action: 'settings.update',
      outcome: 'denied',
      detail: { reason: 'over_cap', role: 'admin' },
    });
  });

  it('applies all changes of a request or none', async () => {
    const answer = await put(admin, organization, { key: IDLE, value: 60 }, { key: LIFETIME, value: -1 });
    expect(answer.status).toBe(400);
    expect(await history(admin)).toEqual([]);
    const unknown = { key: 'provider.allowedProfileIds', value: [crypto.randomUUID()] };
    expect((await put(admin, organization, unknown)).status).toBe(400);
    const nowhere = { key: 'provider.defaultProfileId', value: crypto.randomUUID() };
    expect((await put(admin, organization, nowhere)).status).toBe(400);
    expect((await put(admin, organization, { key: 'nope', value: 1 })).status).toBe(400);
  });
});

describe('preview', () => {
  it('tells what would change and whom it would override', async () => {
    await set(admin, project(), { key: LIFETIME, value: 9000 });
    await set(member, own, { key: LIFETIME, value: 8000 });
    await set(member2, own, { key: LIFETIME, value: 60 });
    await api.createSession(member);
    await api.createSession(member2);
    const preview = async (...changes: object[]) =>
      (await admin.post<SettingsPreview>(`${ORG}/settings/preview`, { ...organization, changes })).body;
    expect(await preview({ key: LIFETIME, cap: 3600 })).toEqual({
      valid: true,
      rejections: [],
      changes: [
        {
          key: LIFETIME,
          before: { value: 604_800, source: 'platform', capped: false },
          after: { value: 3600, source: 'organization', capped: true, cap: 3600, cappedBy: 'organization' },
        },
      ],
      affected: [{ key: LIFETIME, organizations: 0, projects: 1, users: 1, openSessions: 1 }],
    });
    expect((await preview({ key: LIFETIME, value: 60, locked: true })).affected).toEqual([
      { key: LIFETIME, organizations: 0, projects: 1, users: 1, openSessions: 1 },
    ]);
    expect(await preview({ key: IDLE, value: 0 })).toMatchObject({
      valid: false,
      rejections: [{ key: IDLE, reason: 'invalid_value' }],
      changes: [],
    });
    expect(await history(admin, '?scope=organization')).toEqual([]);
  });
});

describe('history and rollback', () => {
  it('keeps who changed what, and goes back to any point as a new change', async () => {
    await set(admin, organization, { key: IDLE, value: 60 });
    await set(admin, organization, { key: IDLE, value: 120, locked: true }, { key: EFFECT, value: 'deny' });
    const [latest, first] = await history(admin);
    expect(latest).toMatchObject({
      actor: { email: 'admin@example.test' },
      scope: 'organization',
      rollbackTo: null,
      changes: [
        { key: IDLE, before: { value: 60, locked: false }, after: { value: 120, locked: true } },
        { key: EFFECT, before: null, after: { value: 'deny', locked: false } },
      ],
    });
    const rollback = (browser: TestBrowser, body: object) =>
      browser.post<SettingsView>(`${ORG}/settings/rollback`, body);
    expect((await rollback(member, { entryId: first?.id })).status).toBe(403);
    expect((await rollback(admin, { entryId: crypto.randomUUID() })).status).toBe(404);

    const restored = await rollback(admin, { entryId: first?.id });
    expect(setting(restored.body, IDLE).own).toEqual({ value: 60, locked: false });
    expect(setting(restored.body, EFFECT).own).toBeNull();
    expect((await rollback(admin, { entryId: first?.id })).status).toBe(409);
    expect((await history(admin))[0]).toMatchObject({ rollbackTo: first?.id });
    // Undoing the undo, and going back to before anything was set.
    const again = await rollback(admin, { entryId: latest?.id });
    expect(setting(again.body, IDLE).own).toEqual({ value: 120, locked: true });
    const empty = await rollback(admin, { entryId: first?.id, to: 'before' });
    expect(empty.body.settings.every(({ own: said }) => said === null)).toBe(true);
    expect(await history(admin)).toHaveLength(5);
    expect((await api.audit()).filter(({ action }) => action === 'settings.rollback')).toMatchObject([
      { outcome: 'ok' },
      { outcome: 'ok' },
      { outcome: 'ok' },
    ]);
  });

  it('checks a rollback like any other change', async () => {
    await set(member, own, { key: IDLE, value: 800 });
    await set(member, own, { key: IDLE, value: 60 });
    const [, first] = await history(member, '?scope=user');
    await set(admin, organization, { key: IDLE, cap: 600 });
    const answer = await member.post(`${ORG}/settings/rollback`, { entryId: first?.id });
    expect(answer.body.error.code).toBe('not_allowed_by_policy');
    expect((await admin.post(`${ORG}/settings/rollback`, { entryId: first?.id })).status).toBe(403);
  });

  it('previews a rollback without doing it', async () => {
    await set(admin, organization, { key: IDLE, value: 60 });
    await set(admin, organization, { key: IDLE, value: 120 }, { key: EFFECT, value: 'deny' });
    await set(member, own, { key: IDLE, value: 90 });
    await api.createSession(member);
    const [latest, first] = await history(admin, '?scope=organization');
    const preview = (browser: TestBrowser, body: object) =>
      browser.post<SettingsPreview>(`${ORG}/settings/rollback/preview`, body);
    const back = { entryId: first?.id };

    const { body } = await preview(admin, back);
    // The same answer as for the changes that it consists of.
    const changes = [
      { key: IDLE, value: 60 },
      { key: EFFECT, clear: true },
    ];
    const same = await admin.post<SettingsPreview>(`${ORG}/settings/preview`, { ...organization, changes });
    expect(body).toEqual(same.body);
    expect(body).toMatchObject({ valid: true, rejections: [] });
    expect(body.changes.map(({ key, after }) => [key, after.value])).toEqual([
      [IDLE, 60],
      [EFFECT, expect.not.stringMatching('deny')],
    ]);
    expect(await history(admin, '?scope=organization')).toHaveLength(2);
    // Nothing to do is an answer here, not a conflict.
    const none = await preview(admin, { entryId: latest?.id });
    expect(none.body).toEqual({ valid: true, rejections: [], changes: [], affected: [] });

    expect((await preview(member, back)).status).toBe(403);
    expect((await preview(admin, { entryId: crypto.randomUUID() })).status).toBe(404);
    // What a cap forbids by now is said before anybody tries.
    const [mine] = await history(member, '?scope=user');
    await set(member, own, { key: IDLE, value: 30 });
    await set(admin, organization, { key: IDLE, cap: 40 });
    expect((await preview(member, { entryId: mine?.id })).body).toMatchObject({
      valid: false,
      rejections: [{ key: IDLE }],
    });
  });

  it("shows members everything but others' own settings", async () => {
    await set(admin, organization, { key: IDLE, value: 60 });
    await set(member, own, { key: IDLE, value: 30 });
    await set(member2, own, { key: IDLE, value: 31 });
    const scopes = async (browser: TestBrowser) => (await history(browser)).map(({ scope }) => scope);
    expect(await scopes(admin)).toEqual(['user', 'user', 'organization']);
    expect(await scopes(member)).toEqual(['user', 'organization']);
    expect(await scopes(viewer)).toEqual(['organization']);
  });
});

describe('the platform', () => {
  it('is for the administrators named in the environment', async () => {
    const change = { changes: [{ key: IDLE, value: 60 }] };
    expect((await member.get(PLATFORM)).status).toBe(403);
    expect((await member.call('PUT', PLATFORM, change)).status).toBe(403);
    expect((await member.post(`${PLATFORM}/preview`, change)).status).toBe(403);
    expect((await member.get(`${PLATFORM}/history`)).status).toBe(403);
    const entryId = crypto.randomUUID();
    expect((await member.post(`${PLATFORM}/rollback/preview`, { entryId })).status).toBe(403);
    const me = async (browser: TestBrowser) => (await browser.get<Me>('/api/v1/me')).body.platformAdmin;
    expect([await me(admin), await me(member)]).toEqual([true, false]);
  });

  it('sets values, locks and caps for every organization, and rolls back', async () => {
    const { body: before } = await admin.get<SettingsView>(PLATFORM);
    // The environment's value counts, but is nothing an administrator said.
    expect(setting(before, IDLE)).toMatchObject({ effective: { value: 900, source: 'platform' }, own: null });
    await set(admin, organization, { key: IDLE, value: 500 });
    await api.createSession(member);
    const changes = [
      { key: IDLE, value: 60, locked: true },
      { key: LIFETIME, cap: 600 },
      { key: 'harness.enabled', value: [] },
    ];
    const preview = await admin.post<SettingsPreview>(`${PLATFORM}/preview`, { changes });
    expect(preview.body.affected).toContainEqual({
      key: IDLE,
      organizations: 1,
      projects: 0,
      users: 0,
      openSessions: 1,
    });
    expect((await admin.call('PUT', PLATFORM, { changes })).status).toBe(200);
    expect((await refusal(admin, organization, { key: IDLE, value: 10 })).code).toBe('setting_locked');
    const { body } = await member.get<SettingsView>(`${ORG}/settings`);
    expect(setting(body, IDLE).effective).toMatchObject({ value: 60, lockedBy: 'platform' });
    expect(setting(body, LIFETIME).effective).toMatchObject({ value: 600, cappedBy: 'platform' });
    const refused = await member.post(`${ORG}/sessions`, { projectId: api.acme.projectId, harness: 'fake' });
    expect(refused.body.error).toMatchObject({
      code: 'harness_not_enabled',
      details: { setting: 'harness.enabled', scope: 'platform' },
    });

    const { items } = (await admin.get<Page<SettingsHistoryEntry>>(`${PLATFORM}/history`)).body;
    expect(items).toMatchObject([{ scope: 'platform', actorUserId: api.acme.userId }]);
    const back = { entryId: items[0]?.id, to: 'before' };
    const undo = await admin.post<SettingsPreview>(`${PLATFORM}/rollback/preview`, back);
    expect(undo.body.valid).toBe(true);
    expect(undo.body.changes.map(({ key }) => key).sort()).toEqual(changes.map(({ key }) => key).sort());
    const rolledBack = await admin.post<SettingsView>(`${PLATFORM}/rollback`, back);
    expect(rolledBack.body.settings.every(({ own: said }) => said === null)).toBe(true);
    expect((await admin.post(`${PLATFORM}/rollback`, back)).status).toBe(409);
  });
});

describe('what depends on settings', () => {
  it('tells the defaults of a new session in its project', async () => {
    await set(admin, project(), { key: IDLE, value: 77 });
    const defaults = async (query: string) =>
      (await member.get<SessionDefaults>(`${ORG}/session-defaults${query}`)).body;
    expect((await defaults('')).idleTimeoutSeconds).toBe(900);
    const there = await defaults(`?projectId=${api.acme.projectId}`);
    expect(there).toMatchObject({ idleTimeoutSeconds: 77, sources: { 'vm.idle_timeout': 'project' } });
    expect(there).toMatchObject((await api.createSession(member)).effective);
  });

  it('never changes a session that exists', async () => {
    const session = await api.createSession(member);
    await set(admin, organization, { key: IDLE, value: 60, locked: true });
    const { body } = await member.get<Session>(`${ORG}/sessions/${session.id}`);
    expect(body.effective).toEqual(session.effective);
  });

  it('narrows the harnesses and the kinds of logins', async () => {
    const wide = await startTestApi({ env: { YOKE_ENABLED_HARNESSES: 'fake,codex' } });
    try {
      const boss = await wide.browser('admin@example.test');
      const harnesses = async () =>
        (await boss.get<Page<HarnessView>>(`${ORG}/harnesses`)).body.items.filter(({ enabled }) => enabled);
      expect((await harnesses()).map(({ kind }) => kind).sort()).toEqual(['codex', 'fake']);
      await set(
        boss,
        organization,
        { key: 'harness.enabled', value: ['codex'] },
        { key: 'harness.allowStoredSubscriptions', value: false },
      );
      const [codex, ...others] = await harnesses();
      expect(others).toEqual([]);
      const stored = codex?.authModes.find(({ mode }) => mode === 'subscription_stored');
      expect(stored?.enabled).toBe(false);
      const login = {
        harness: 'codex',
        mode: 'subscription_stored',
        label: 'x',
        scope: 'personal',
        credential: '{}',
      };
      const refused = await boss.post(`${ORG}/harness-accounts`, login);
      expect(refused.body.error.code).toBe('auth_mode_not_allowed');
    } finally {
      await wide.close();
    }
  });
});
