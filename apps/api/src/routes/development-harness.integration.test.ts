import type {
  HarnessModelsView,
  HarnessView,
  Session,
  SessionDefaults,
  SessionListItem,
  SettingsView,
} from '@yoke/contracts';
import type { Page } from '@yoke/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';

const ORG = '/api/v1/orgs/acme';
const PLATFORM = '/api/v1/platform/settings';
const ENABLED = 'harness.enabled';
const env = { YOKE_PLATFORM_ADMINS: 'admin@example.test' };

/** An installation from when the scripted harness could be turned on, and the same one afterwards. */
let before: TestApi;
let hosted: TestApi;
let admin: TestBrowser;
let old: Session;
beforeAll(async () => {
  before = await startTestApi({ env: { ...env, YOKE_ENABLED_HARNESSES: 'fake,codex' } });
  const then = await before.browser('admin@example.test');
  old = await before.createSession(then, { title: 'From before' });
  for (const [path, value] of [
    [PLATFORM, ['fake', 'codex']],
    [`${ORG}/settings`, ['codex', 'fake']],
  ] as const) {
    const scope = path === PLATFORM ? {} : { scope: 'organization' };
    const saved = await then.call('PUT', path, { ...scope, changes: [{ key: ENABLED, value }] });
    expect(saved.status).toBe(200);
  }
  hosted = await startTestApi({
    env: { ...env, YOKE_ENV: 'production', YOKE_ENABLED_HARNESSES: 'codex' },
    replicaOf: before,
  });
  admin = await hosted.browser('admin@example.test');
});
afterAll(async () => {
  await hosted.close();
  await before.close();
});

describe('the scripted harness on a hosted installation', () => {
  it('is in no list of harnesses, whatever was stored before', async () => {
    const harnesses = (await admin.get<Page<HarnessView>>(`${ORG}/harnesses`)).body.items;
    expect(harnesses.map(({ kind, enabled }) => [kind, enabled])).toEqual([
      ['claude-code', false],
      ['codex', true],
      ['antigravity', false],
    ]);
    const models = (await admin.get<Page<HarnessModelsView>>(`${ORG}/harness-models`)).body.items;
    expect(models.map(({ harness }) => harness)).toEqual(['codex']);
    const defaults = (await admin.get<SessionDefaults>(`${ORG}/session-defaults`)).body;
    expect(Object.keys(defaults.provider.defaultProfileIds)).toEqual(['codex']);
  });

  it.each([PLATFORM, `${ORG}/settings`])('is in no setting of %s', async (path) => {
    const { settings } = (await admin.get<SettingsView>(path)).body;
    expect(settings.filter(({ harness }) => harness === 'fake')).toEqual([]);
    const enabled = settings.find(({ key }) => key === ENABLED);
    expect(enabled?.options).toEqual(['claude-code', 'codex', 'antigravity']);
    expect([enabled?.effective.value, enabled?.own?.value]).toEqual([['codex'], ['codex']]);
  });

  it('starts no session, and nothing can be stored for it or turn it on', async () => {
    const { projectId } = hosted.acme;
    const session = await admin.post(`${ORG}/sessions`, { projectId, harness: 'fake' });
    expect(session.body.error.code).toBe('harness_not_enabled');
    const account = { harness: 'fake', mode: 'api_key', label: 'x', scope: 'personal', credential: 'x' };
    expect((await admin.post(`${ORG}/harness-accounts`, account)).body.error.code).toBe(
      'harness_not_enabled',
    );
    for (const change of [
      { key: ENABLED, value: ['fake', 'codex'] },
      { key: 'model.fake.effort', value: 'low' },
    ]) {
      const refused = await admin.call<{ error?: { code: string } }>('PUT', PLATFORM, { changes: [change] });
      expect(refused.body.error?.code).toBe('validation_failed');
    }
  });

  it('leaves its old sessions readable', async () => {
    const { items } = (await admin.get<Page<SessionListItem>>(`${ORG}/sessions`)).body;
    expect(items.find(({ id }) => id === old.id)).toMatchObject({ harness: 'fake', title: 'From before' });
    const view = await admin.get<SettingsView>(`${ORG}/settings?sessionId=${old.id}`);
    expect(view.status).toBe(200);
    const message = await admin.post(`${ORG}/sessions/${old.id}/messages`, { body: 'hello' });
    expect(message.body.error.code).toBe('harness_not_enabled');
  });

  it('is there when the installation names it, and in development', async () => {
    const kinds = async (api: TestApi) => {
      const browser = await api.browser('admin@example.test');
      const { items } = (await browser.get<Page<HarnessView>>(`${ORG}/harnesses`)).body;
      return items.map(({ kind }) => kind);
    };
    const asked = await startTestApi({
      env: { YOKE_ENV: 'production', YOKE_ENABLED_HARNESSES: 'fake' },
      replicaOf: before,
    });
    try {
      expect(await kinds(asked)).toContain('fake');
      expect(await kinds(before)).toContain('fake');
    } finally {
      await asked.close();
    }
  });
});
