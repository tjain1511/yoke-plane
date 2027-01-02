import { type ComputeAdapter, computeAdapters } from '@yoke/compute-adapters';
import { API_KEY, FakeDaytona } from '@yoke/compute-adapters/testing/daytona';
import {
  type CreatedWebhookEndpoint,
  ProfileDeletion,
  ProviderProfileDetail,
  ProviderProfileList,
  type ProviderProfileView,
  type Session,
  type SettingsHistoryEntry,
} from '@yoke/contracts';
import {
  beginProfileRemoval,
  lockProviderProfileForRemoval,
  lockSettings,
  type Trx,
  withTenant,
} from '@yoke/db';
import { createTestSession, resetSessions } from '@yoke/db/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { machineAddresses } from '../config.ts';
import { type Answer, startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';

const ORG = '/api/v1/orgs/acme';
const PROFILES = `${ORG}/provider-profiles`;
const WRONG_KEY = 'synthetic-daytona-key-wrong';
const EC2 = {
  kind: 'aws-ec2',
  config: { region: 'eu-west-1', instanceType: 't3.small', volumeGib: 20 },
  credentials: { accessKeyId: 'AKIASYNTHETIC0000001', secretAccessKey: 'synthetic-aws-secret-key' },
};
const RAILWAY = {
  kind: 'railway',
  config: { projectId: '0193f3a0-0000-4000-8000-0000000000b1', memoryMib: 1024 },
  credentials: { token: 'synthetic-railway-token' },
};
/** Addresses as a hosted installation has them. Nothing connects to them here. */
const PUBLIC = { YOKE_CONTROL_PLANE_URL: 'https://yoke.example.com' };
const codex = { harnesses: [{ kind: 'codex', version: '1.2.3' }] };

let daytona: FakeDaytona;
let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;

/** The real Daytona adapter, talking to the fake server. Users cannot choose the address. */
function daytonaAdapter(): ComputeAdapter {
  const adapter = computeAdapters({ daytona: { platformId: 'test' }, machineAddresses: PUBLIC })('daytona');
  const redirected = <T extends { profile: { config: object } }>(ctx: T) => ({
    ...ctx,
    profile: { ...ctx.profile, config: { ...ctx.profile.config, baseUrl: daytona.url } },
  });
  return {
    ...adapter,
    capabilities: (ctx) => adapter.capabilities(redirected(ctx)),
    validateProfile: (ctx) => adapter.validateProfile(redirected(ctx)),
  };
}

beforeAll(async () => {
  daytona = await FakeDaytona.start();
  const others = computeAdapters({
    ec2: { platformId: 'test' },
    railway: { platformId: 'test' },
    machineAddresses: PUBLIC,
  });
  const adapter = daytonaAdapter();
  api = await startTestApi({
    computeAdapterFor: (kind) => (kind === 'daytona' ? adapter : others(kind)),
    env: { YOKE_ENABLED_HARNESSES: 'fake,codex', YOKE_DEV_TURN_ENV: '{"OPENAI_API_KEY":"synthetic"}' },
  });
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
  // Also an admin elsewhere, so that a refusal there is about the resource and not the role.
  await api.db.owner
    .updateTable('memberships')
    .set({ role: 'admin' })
    .where('organization_id', '=', api.globex.organizationId)
    .where('user_id', '=', api.acme.userId)
    .execute();
});
afterAll(async () => {
  await api.close();
  await daytona.close();
});

let names = 0;
async function create(input: object = {}): Promise<ProviderProfileDetail> {
  const { status, body } = await admin.post<ProviderProfileDetail>(PROFILES, {
    kind: 'daytona',
    name: `Daytona ${String(++names)}`,
    credentials: { apiKey: API_KEY },
    ...input,
  });
  expect(status, JSON.stringify(body)).toBe(201);
  return ProviderProfileDetail.strict().parse(body);
}
const act = (id: string, action: string, body?: object) =>
  admin.post<ProviderProfileDetail>(`${PROFILES}/${id}/${action}`, body);
async function enabled(input: object = {}): Promise<ProviderProfileDetail> {
  const { id } = await create(input);
  expect((await act(id, 'validate')).body.validation).toMatchObject({ state: 'valid', problems: [] });
  const { status, body } = await act(id, 'enable');
  expect(status).toBe(200);
  return body;
}
const rename = (id: string, name: string, browser = admin, org = ORG) =>
  browser.call<ProviderProfileDetail & { error: { code: string; message: string } }>(
    'PATCH',
    `${org}/provider-profiles/${id}`,
    { name },
  );
const annotate = (id: string, body: object, browser = admin, org = ORG) =>
  browser.call<ProviderProfileDetail>('PATCH', `${org}/provider-profiles/${id}`, body);
const session = (providerProfileId: string, harness = 'fake') =>
  member.post<Session & { error: { code: string; message: string } }>(`${ORG}/sessions`, {
    projectId: api.acme.projectId,
    harness,
    providerProfileId,
  });
const secretOf = (profileId: string, version: number) =>
  api.db.owner
    .selectFrom('provider_profile_versions as v')
    .innerJoin('secrets as s', 's.id', 'v.credential_secret_id')
    .select(['s.id', 's.revoked_at'])
    .where('v.profile_id', '=', profileId)
    .where('v.version', '=', version)
    .executeTakeFirstOrThrow();

describe('provider profiles', () => {
  it('go from draft over valid to enabled, and are usable only then', async () => {
    const draft = await create({ config: { region: 'us', memoryMib: 4096 } });
    expect(draft).toMatchObject({
      kind: 'daytona',
      version: 1,
      disabled: true,
      validation: { state: 'draft', checkedAt: null, problems: [] },
      credential: { version: 1, lastUsedAt: null },
      versions: [{ version: 1, current: true, config: { region: 'us', memoryMib: 4096 } }],
    });
    expect((await act(draft.id, 'enable')).status).toBe(409);
    expect((await session(draft.id)).body.error.code).toBe('provider_incompatible');

    const valid = (await act(draft.id, 'validate')).body;
    expect(valid).toMatchObject({
      disabled: true,
      capabilities: { isolation: 'microvm', harnesses: [] },
      validation: { state: 'valid' },
    });
    expect(valid.credential?.lastUsedAt).not.toBeNull();
    expect(daytona.sandboxes.size).toBe(0);

    expect((await act(draft.id, 'enable')).body.disabled).toBe(false);
    const { status, body } = await session(draft.id);
    expect(status).toBe(201);
    const pinned = await api.db.owner
      .selectFrom('sessions as s')
      .innerJoin('provider_profile_versions as v', 'v.id', 's.provider_profile_version_id')
      .select(['v.version', 'v.profile_id'])
      .where('s.id', '=', body.id)
      .executeTakeFirstOrThrow();
    expect(pinned).toEqual({ version: 1, profile_id: draft.id });

    expect((await act(draft.id, 'disable')).body.disabled).toBe(true);
    expect((await session(draft.id)).body.error.message).toMatch(/disabled/);
    expect((await member.get<Session>(`${ORG}/sessions/${body.id}`)).body.status).toBe('open');
  });

  it('say in the words of the provider what is wrong, without the credential', async () => {
    const { id } = await create({ credentials: { apiKey: WRONG_KEY } });
    const refused = (await act(id, 'validate')).body.validation;
    expect(refused.state).toBe('invalid');
    expect(refused.problems).toEqual([expect.stringMatching(/did not accept the API key/)]);
    expect((await act(id, 'enable')).body).toMatchObject({ error: { code: 'conflict' } });

    const region = await create({ config: { region: 'nowhere' } });
    expect((await act(region.id, 'validate')).body.validation.problems).toEqual([
      expect.stringMatching(/no region "nowhere"/),
    ]);
    const none = await create({ credentials: undefined });
    expect(none.credential).toBeNull();
    expect((await act(none.id, 'validate')).body.validation.state).toBe('invalid');
  });

  it('fail the check on an installation that cloud machines cannot reach', async () => {
    const none = { daytona: {}, ec2: {}, railway: {} };
    // The configuration of the local stack.
    const addresses = machineAddresses({
      YOKE_CONTROL_PLANE_URL: 'http://api:8080',
      YOKE_GATEWAY_URL: 'http://gateway:8090',
    });
    const local = await startTestApi({
      replicaOf: api,
      computeAdapterFor: computeAdapters({ ...none, machineAddresses: addresses }),
    });
    try {
      const { id } = await create();
      const browser = await local.browser('admin@example.test');
      const checked = await browser.post<ProviderProfileDetail>(`${PROFILES}/${id}/validate`);
      expect(checked.body.validation).toMatchObject({
        state: 'invalid',
        problems: [
          expect.stringContaining('YOKE_PLATFORM_ID is not set'),
          expect.stringMatching(/YOKE_CONTROL_PLANE_URL \(api:8080\), YOKE_GATEWAY_URL \(gateway:8090\)/),
        ],
      });
      expect((await browser.post(`${PROFILES}/${id}/enable`)).status).toBe(409);
    } finally {
      await local.close();
    }
  });

  it('say which limit of the account a size exceeds, and refuse one that contradicts itself', async () => {
    const { id } = await create({ config: { cpuMax: 65, diskMaxMib: 1_048_576 } });
    expect((await act(id, 'validate')).body.validation.problems).toEqual([
      'cpuMax: at most 64 cores on this account',
      'diskMaxMib: at most 524288 MiB on this account',
    ]);
    const refused = await act(id, 'versions', { config: { memoryMib: 4096, memoryMaxMib: 2048 } });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({
      error: { code: 'validation_failed', details: { fields: [{ path: 'memoryMaxMib' }] } },
    });
  });

  it('change by adding versions, and sessions keep theirs', async () => {
    const { id, versions } = await enabled({ config: codex });
    const [first] = versions;
    const added = await act(id, 'versions', { config: { region: 'us' } });
    expect(added.status).toBe(201);
    // Version 1 stays what new sessions get until version 2 is enabled.
    expect(added.body).toMatchObject({
      version: 1,
      disabled: false,
      versions: [{ version: 2, current: false, validation: { state: 'draft' } }, first],
    });
    const before = (await session(id)).body;
    await act(id, 'validate');
    expect((await act(id, 'enable')).body).toMatchObject({ version: 2, capabilities: { harnesses: [] } });
    const after = (await session(id)).body;
    const pinned = await api.db.owner
      .selectFrom('sessions as s')
      .innerJoin('provider_profile_versions as v', 'v.id', 's.provider_profile_version_id')
      .select(['s.id', 'v.version'])
      .where('s.id', 'in', [before.id, after.id])
      .execute();
    expect(new Map(pinned.map((row) => [row.id, row.version]))).toEqual(
      new Map([
        [before.id, 1],
        [after.id, 2],
      ]),
    );
    // Back to an earlier version.
    expect((await act(id, 'enable', { version: 1 })).body.version).toBe(1);
    expect((await act(id, 'enable', { version: 9 })).status).toBe(404);
  });

  it('are renamed, and sessions show the new name', async () => {
    const before = await enabled({ config: codex });
    const other = await create();
    const { id } = before;
    const started = (await session(id)).body;
    const name = `Renamed ${id}`;
    // The ID in a path may be in capitals. The audit log has it as everywhere else.
    const { status, body } = await rename(id.toUpperCase(), ` ${name} `);
    expect(status, JSON.stringify(body)).toBe(200);
    expect(ProviderProfileDetail.strict().parse(body)).toEqual({ ...before, name });
    expect((await member.get<Session>(`${ORG}/sessions/${started.id}`)).body.provider).toEqual({
      ...{ id, kind: 'daytona', name, canPause: true },
    });

    // Again changes nothing and is not audited.
    expect((await rename(id, name)).status).toBe(200);
    const taken = await rename(id, other.name);
    expect(taken.status).toBe(409);
    expect(taken.body.error).toMatchObject({
      code: 'conflict',
      message: 'a provider profile with this name already exists',
    });
    const renames = (await api.audit()).filter(({ action }) => action === 'provider_profile.rename');
    expect(renames).toMatchObject([{ detail: { from: before.name, to: name } }]);
    // The old name is free again.
    expect((await rename(other.id, before.name)).status).toBe(200);
  });

  it('have a note, which is no part of a version', async () => {
    const before = await enabled({ config: codex, note: ' For quick\nquestions ' });
    const { id } = before;
    expect(before.note).toBe('For quick questions');
    const started = (await session(id)).body;

    const note = 'For heavy builds, costs more';
    const { status, body } = await annotate(id, { note });
    expect(status, JSON.stringify(body)).toBe(200);
    expect(ProviderProfileDetail.strict().parse(body)).toEqual({ ...before, note });
    // Again changes nothing and is not audited.
    expect((await annotate(id, { note: `${note} ` })).body.note).toBe(note);
    expect((await rename(id, `Noted ${id}`)).body.note).toBe(note);
    // Members choose with it.
    const list = (await member.get<ProviderProfileList>(PROFILES)).body;
    expect(ProviderProfileList.parse(list).items.find((item) => item.id === id)).toMatchObject({ note });
    expect((await member.get<Session>(`${ORG}/sessions/${started.id}`)).body.provider?.id).toBe(id);

    expect((await annotate(id, { name: before.name, note: '' })).body).toEqual({ ...before, note: null });
    expect((await annotate(id, { note: null })).body.note).toBeNull();
    const changes = (await api.audit()).filter(({ action }) => action === 'provider_profile.change_note');
    expect(changes.map(({ detail }) => detail)).toEqual([
      { from: 'For quick questions', to: note },
      { from: note, to: null },
    ]);
  });

  it('say how large their machines are, as far as the current version does', async () => {
    const { id, machine } = await enabled({ config: { region: 'us', cpuMax: 4 } });
    const first = { region: 'us', vcpus: { min: 2, max: 8 }, memoryMib: { min: 2048 } };
    expect(machine).toEqual(first);
    const draft = await act(id, 'versions', { config: { memoryMib: 4096 } });
    expect(draft.body.machine).toEqual(first);
    await act(id, 'validate');
    expect((await act(id, 'enable')).body.machine).toEqual({ vcpus: { min: 2 }, memoryMib: { min: 4096 } });
    expect((await create({ ...EC2, name: 'Sized' })).machine).toEqual({
      ...{ region: 'eu-west-1', instanceType: 't3.small', diskMib: { min: 20_480, max: 20_480 } },
    });
  });

  it('give a name to one of two that ask for it at once', async () => {
    const [one, two] = [await create(), await create()];
    const answers = await Promise.all([one, two].map(({ id }) => rename(id, 'Wanted by both')));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
  });

  it('replace a credential for every version once the new one is enabled', async () => {
    const { id, credential } = await enabled();
    const old = await secretOf(id, 1);
    // A draft with a wrong key does not disturb what runs.
    await act(id, 'versions', { credentials: { apiKey: WRONG_KEY } });
    const wrong = await secretOf(id, 2);
    expect((await act(id, 'validate')).body.versions[0]?.validation.state).toBe('invalid');
    expect((await secretOf(id, 1)).id).toBe(old.id);

    const rotated = (await act(id, 'versions', { credentials: { apiKey: `${API_KEY} ` } })).body;
    expect(rotated.versions[0]?.config).toEqual({});
    expect(rotated.credential).toEqual(credential === null ? null : expect.objectContaining(credential));
    await act(id, 'validate');
    await act(id, 'enable');
    const current = await secretOf(id, 3);
    expect([(await secretOf(id, 1)).id, (await secretOf(id, 2)).id]).toEqual([current.id, current.id]);
    expect(current.revoked_at).toBeNull();
    const ended = await api.db.owner
      .selectFrom('secrets')
      .select(['revoked_at', 'ciphertext'])
      .where('id', 'in', [old.id, wrong.id])
      .execute();
    expect(ended).toHaveLength(2);
    for (const secret of ended) {
      expect(secret.revoked_at).not.toBeNull();
      expect(secret.ciphertext).toHaveLength(0);
    }
  });

  it('refuse a harness their machines do not have', async () => {
    const without = await enabled();
    const answer = await session(without.id, 'codex');
    expect(answer.body.error).toMatchObject({
      code: 'provider_incompatible',
      message: expect.stringMatching(/do not have the codex harness/) as string,
    });
    expect((await session((await enabled({ config: codex })).id, 'codex')).status).toBe(201);
  });

  it('are changed by admins only, and belong to one organization', async () => {
    const { id } = await create();
    const attempts: [string, object?][] = [
      [PROFILES, { kind: 'local', name: 'Mine' }],
      ...['validate', 'enable', 'disable'].map((action): [string] => [`${PROFILES}/${id}/${action}`]),
      [`${PROFILES}/${id}/versions`, { config: {} }],
    ];
    for (const [path, body] of attempts) expect((await member.post(path, body)).status, path).toBe(403);
    expect((await rename(id, 'Mine', member)).status).toBe(403);
    expect((await annotate(id, { note: 'Mine' }, member)).status).toBe(403);
    expect((await member.get(`${PROFILES}/${id}`)).status).toBe(200);
    const elsewhere = `/api/v1/orgs/globex/provider-profiles/${id}`;
    expect((await admin.get(elsewhere)).status).toBe(404);
    for (const action of ['validate', 'enable', 'disable']) {
      expect((await admin.post(`${elsewhere}/${action}`)).status, action).toBe(404);
    }
    expect((await rename(id, 'Mine', admin, '/api/v1/orgs/globex')).status).toBe(404);
    expect((await annotate(id, { note: 'Mine' }, admin, '/api/v1/orgs/globex')).status).toBe(404);
    expect((await admin.get<ProviderProfileDetail>(`${PROFILES}/${id}`)).body.note).toBeNull();
    expect((await rename(crypto.randomUUID(), 'Mine')).status).toBe(404);
    expect((await admin.post(`${elsewhere}/versions`, { config: {} })).status).toBe(404);
  });

  it('refuse input that does not fit', async () => {
    const { id, name } = await create();
    const base = { kind: 'daytona', name: 'Another' };
    for (const input of [
      { ...base, config: { baseUrl: 'https://example.test' } },
      { ...base, credentials: { apiKey: '' } },
      { ...base, kind: 'mainframe' },
      { ...base, kind: 'railway' },
      { ...base, kind: 'railway', config: RAILWAY.config, credentials: { apiKey: 'x' } },
      { ...base, kind: 'aws-ec2', config: { region: 'not a region' } },
      { ...base, kind: 'aws-ec2', config: EC2.config, credentials: { accessKeyId: 'x' } },
      { kind: 'local', name: 'Local 2', credentials: { apiKey: 'x' } },
    ]) {
      expect((await admin.post(PROFILES, input)).status).toBe(400);
    }
    expect((await admin.post(PROFILES, { ...base, name })).status).toBe(409);
    expect((await rename(id, '  ')).status).toBe(400);
    for (const body of [{}, { note: 'x'.repeat(201) }, { note: 1 }, { note: 'x', config: {} }]) {
      expect((await annotate(id, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await admin.post(PROFILES, { ...base, note: 'x'.repeat(201) })).status).toBe(400);
    expect((await act(id, 'versions', {})).status).toBe(400);
    expect((await act(id, 'versions', { config: { cpu: -1 } })).status).toBe(400);
    const local = await create({ kind: 'local', name: 'Local 2', credentials: undefined });
    expect((await act(local.id, 'versions', { credentials: { apiKey: 'x' } })).status).toBe(400);
  });

  it.each([EC2, RAILWAY])(
    'accept $kind, whose versions have settings and credentials of its own',
    async (input) => {
      const { id, versions, credential } = await create(input);
      expect(versions[0]?.config).toEqual(input.config);
      expect(credential).not.toBeNull();
      const wrong = await act(id, 'versions', { credentials: { apiKey: 'x' } });
      expect(wrong.status).toBe(400);
      expect(JSON.stringify(wrong.body)).toContain('credentials.');
      expect((await act(id, 'versions', { config: { apiUrl: 'https://example.test' } })).status).toBe(400);
      const { status, body } = await act(id, 'versions', { credentials: input.credentials });
      expect(status).toBe(201);
      // Settings that are not given stay.
      expect(body.versions[0]).toMatchObject({ version: 2, config: input.config });
    },
  );

  it('offer the local provider in development only', async () => {
    const production = await startTestApi({ env: { YOKE_ENV: 'production' } });
    try {
      const browser = await production.browser('admin@example.test');
      const answer = await browser.post(PROFILES, { kind: 'local', name: 'Local 2' });
      expect(answer.body.error.code).toBe('provider_incompatible');
      const offered = async (on: TestBrowser) =>
        ProviderProfileList.strict().parse((await on.get(PROFILES)).body).offeredKinds;
      expect(await offered(browser)).toEqual(['daytona', 'aws-ec2', 'railway']);
      expect(await offered(admin)).toEqual(['daytona', 'aws-ec2', 'railway', 'local']);
    } finally {
      await production.close();
    }
  });

  it('audit every step and use, and never show the credential', async () => {
    const audit = await api.audit();
    const actions = audit.map(({ action }) => action);
    for (const step of ['create', 'add_version', 'validate', 'enable', 'disable', 'rotate_credentials']) {
      expect(actions).toContain(`provider_profile.${step}`);
    }
    const uses = audit.filter(({ action }) => action === 'secret.resolve');
    expect(uses.length).toBeGreaterThan(5);
    for (const { detail } of uses) {
      expect(detail).toMatchObject({ purpose: 'provider.validate', profileId: expect.any(String) as string });
    }
    const list = (await admin.get<{ items: ProviderProfileView[] }>(PROFILES)).body.items;
    const details = await Promise.all(list.map(({ id }) => admin.get(`${PROFILES}/${id}`)));
    const jobs = await api.db.owner.selectFrom('jobs').selectAll().execute();
    const versions = await api.db.owner.selectFrom('provider_profile_versions').selectAll().execute();
    const everything = JSON.stringify([audit, list, details, jobs, versions, api.logs]);
    expect(everything).not.toContain(API_KEY);
    expect(everything).not.toContain(WRONG_KEY);
    expect(everything).not.toContain(EC2.credentials.secretAccessKey);
    expect(everything).not.toContain(RAILWAY.credentials.token);
  });
});

describe('deleting a provider profile', () => {
  interface Failed {
    error: { code: string; message: string };
  }
  const now = new Date();
  const remove = (id: string, browser = admin) =>
    browser.call<ProfileDeletion & Failed>('DELETE', `${PROFILES}/${id}`);
  const removeNow = (id: string, browser = admin) =>
    browser.post<ProfileDeletion & Failed>(`${PROFILES}/${id}/remove-now`);
  const list = async () => ProviderProfileList.strict().parse((await admin.get(PROFILES)).body);
  const rowOf = (id: string) =>
    api.db.owner.selectFrom('provider_profiles').selectAll().where('id', '=', id).executeTakeFirst();
  const secretsRevoked = async (ids: string[]) => {
    const rows = await api.db.owner
      .selectFrom('secrets')
      .select('revoked_at')
      .where('id', 'in', ids)
      .execute();
    expect(rows).toHaveLength(ids.length);
    return rows.map((row) => row.revoked_at !== null);
  };
  const auditOf = (id: string) =>
    api.db.owner
      .selectFrom('audit_log')
      .select(['action', 'actor_kind', 'detail'])
      .where('target_id', '=', id)
      .orderBy('at')
      .orderBy('id')
      .execute();
  const start = (providerProfileId: string) =>
    member.post<Session & Failed>(`${ORG}/sessions`, {
      projectId: api.acme.projectId,
      harness: 'fake',
      providerProfileId,
      firstMessage: 'hello',
    });
  const addWebhook = (providerProfileId: string | null, name = 'Hook', enabled_ = true) =>
    admin.post<CreatedWebhookEndpoint & Failed>(`${ORG}/webhooks`, {
      name,
      projectId: api.acme.projectId,
      harness: 'fake',
      providerProfileId,
      promptTemplate: 'x',
      enabled: enabled_,
    });
  const removeWebhook = (id: string) => admin.call('DELETE', `${ORG}/webhooks/${id}`);
  const set = (changes: object[], place: object = { scope: 'organization' }) =>
    admin.call<Failed>('PUT', `${ORG}/settings`, { ...place, changes });
  /** Leaves the profile with a session whose turn and machine are over. */
  const use = async (id: string, status: 'destroyed' | 'paused' = 'destroyed') => {
    const { id: versionId } = await api.db.owner
      .selectFrom('provider_profile_versions')
      .select('id')
      .where('profile_id', '=', id)
      .orderBy('version')
      .limit(1)
      .executeTakeFirstOrThrow();
    const tenant = { ...api.acme, profileId: id, profileVersionId: versionId };
    const { sessionId, turnId, machine } = await createTestSession(api.db.app, tenant, now);
    await api.db.owner.updateTable('turns').set({ status: 'completed' }).where('id', '=', turnId).execute();
    await api.db.owner
      .updateTable('session_vms')
      .set({ status, destroyed_at: status === 'destroyed' ? now : null })
      .where('id', '=', machine.id)
      .execute();
    return { sessionId, turnId, machineId: machine.id };
  };
  /** Sends the request while a removal of the profile holds its locks, and removes it before the answer. */
  const duringRemoval = async <T>(
    id: string,
    lock: (trx: Trx) => Promise<unknown>,
    request: () => Promise<Answer<T>>,
  ): Promise<Answer<T>> => {
    const { answer } = await withTenant(api.db.app, api.acme, async (trx) => {
      await lock(trx);
      const pending = request();
      await until(async () => {
        const { rows } = await sql`select from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`.execute(api.db.owner);
        return rows.length > 0;
      }, 'the request to wait for the removal');
      await beginProfileRemoval(trx, api.acme, { profileId: id, now });
      return { answer: pending };
    });
    return answer;
  };

  beforeEach(() => resetSessions(api.db.owner));

  it('is refused while a machine, a turn, a webhook or a setting needs it, and says which', async () => {
    const { id } = await enabled();
    const refusal = async () => {
      const { status, body } = await remove(id);
      expect(status, JSON.stringify(body)).toBe(409);
      expect(body.error.code).toBe('conflict');
      return body.error.message;
    };
    const { turnId, machineId } = await use(id, 'paused');
    expect(await refusal()).toMatch(/1 machine\b/);
    await api.db.owner
      .updateTable('session_vms')
      .set({ status: 'destroyed', destroyed_at: now })
      .where('id', '=', machineId)
      .execute();
    const turn = (status: 'running' | 'completed') =>
      api.db.owner.updateTable('turns').set({ status }).where('id', '=', turnId).execute();
    await turn('running');
    expect(await refusal()).toMatch(/1 turn\b/);
    await turn('completed');

    const hooks = [await addWebhook(id, 'Nightly'), await addWebhook(id, 'Triage', false)];
    expect(await refusal()).toMatch(/"Nightly", "Triage"/);
    for (const { body } of hooks) expect((await removeWebhook(body.id)).status).toBe(204);

    const project = { scope: 'project', scopeId: api.acme.projectId };
    expect((await set([{ key: 'provider.allowedProfileIds', value: [id] }])).status).toBe(200);
    expect((await set([{ key: 'provider.defaultProfileId', value: id }], project)).status).toBe(200);
    const message = await refusal();
    expect(message).toContain('Provider profiles (organization)');
    expect(message).toMatch(/Default provider profile \(project .+\)/);
    expect(message).not.toMatch(/machine|turn|webhook/);
    await set([{ key: 'provider.allowedProfileIds', clear: true }]);
    await set([{ key: 'provider.defaultProfileId', clear: true }], project);
    expect((await rowOf(id))?.removing_at).toBeNull();
    expect((await auditOf(id)).map(({ action }) => action)).not.toContain('provider_profile.delete');
    expect((await remove(id)).body).toEqual({ state: 'removing' });
  });

  it('erases one that nothing refers to, with its credentials', async () => {
    const { id, name } = await enabled();
    await act(id, 'versions', { credentials: { apiKey: WRONG_KEY } });
    const secrets = [(await secretOf(id, 1)).id, (await secretOf(id, 2)).id];
    // The ID in a path may be in capitals. The audit log has it as everywhere else.
    const { status, body } = await remove(id.toUpperCase());
    expect(status, JSON.stringify(body)).toBe(200);
    expect(ProfileDeletion.strict().parse(body)).toEqual({ state: 'removed' });
    expect(await rowOf(id)).toBeUndefined();
    expect(await secretsRevoked(secrets)).toEqual([true, true]);
    expect((await auditOf(id)).at(-1)).toEqual({
      action: 'provider_profile.delete',
      actor_kind: 'user',
      detail: { kind: 'daytona', name, state: 'removed' },
    });
    expect((await remove(id)).status).toBe(404);
    expect((await removeNow(id)).status).toBe(404);
  });

  it('keeps one that only a removed webhook names, and needs no cleanup for it', async () => {
    const { id, name } = await enabled();
    const secret = (await secretOf(id, 1)).id;
    await removeWebhook((await addWebhook(id)).body.id);
    expect((await remove(id)).body).toEqual({ state: 'removed' });
    expect((await rowOf(id))?.removed_at).not.toBeNull();
    expect(await secretsRevoked([secret])).toEqual([true]);
    const { items, removing } = await list();
    expect([...items, ...removing].map((profile) => profile.id)).not.toContain(id);
    // Its name is free again.
    expect((await create({ name })).name).toBe(name);
  });

  it('takes one that had a machine away from everything until its provider is cleaned up', async () => {
    const { id, name } = await enabled();
    const other = await enabled();
    const { sessionId } = await use(other.id);
    const hook = (await addWebhook(null)).body;
    await use(id);
    const secret = (await secretOf(id, 1)).id;
    expect((await remove(id)).body).toEqual({ state: 'removing' });

    const { items, removing } = await list();
    expect(items.map((profile) => profile.id)).not.toContain(id);
    expect(removing.filter((profile) => profile.id === id)).toEqual([
      {
        ...{ id, kind: 'daytona', name, error: null, credentialsReplaced: false },
        requestedAt: expect.any(String) as string,
      },
    ]);
    expect(await secretsRevoked([secret])).toEqual([false]);
    // Its name is taken until then.
    expect((await rename(other.id, name)).status).toBe(409);

    const answers = {
      detail: await admin.get(`${PROFILES}/${id}`),
      version: await act(id, 'versions', { config: {} }),
      validate: await act(id, 'validate'),
      enable: await act(id, 'enable'),
      disable: await act(id, 'disable'),
      rename: await rename(id, 'Too late'),
      again: await remove(id),
      start: await start(id),
      move: await admin.post(`${ORG}/sessions/${sessionId}/move`, { providerProfileId: id }),
      webhook: await addWebhook(id),
      changedWebhook: await admin.call('PATCH', `${ORG}/webhooks/${hook.id}`, { providerProfileId: id }),
    };
    for (const [what, { status }] of Object.entries(answers)) expect(status, what).toBe(404);
    await removeWebhook(hook.id);
  });

  it('can be finished without the cleanup, but only once it began', async () => {
    const { id, name } = await enabled();
    await act(id, 'versions', { credentials: { apiKey: WRONG_KEY } });
    const secrets = [(await secretOf(id, 1)).id, (await secretOf(id, 2)).id];
    await use(id);
    expect((await removeNow(id)).body.error.code).toBe('conflict');
    expect(await secretsRevoked(secrets)).toEqual([false, false]);
    await remove(id);
    expect((await removeNow(id, member)).status).toBe(403);
    const { status, body } = await removeNow(id);
    expect(status, JSON.stringify(body)).toBe(200);
    expect(ProfileDeletion.strict().parse(body)).toEqual({ state: 'removed' });
    expect(await secretsRevoked(secrets)).toEqual([true, true]);
    expect((await rowOf(id))?.removed_at).not.toBeNull();
    expect((await list()).removing.map((profile) => profile.id)).not.toContain(id);
    expect((await auditOf(id)).slice(-2)).toEqual([
      {
        action: 'provider_profile.delete',
        actor_kind: 'user',
        detail: { kind: 'daytona', name, state: 'removing' },
      },
      { action: 'provider_profile.force_remove', actor_kind: 'user', detail: { kind: 'daytona', name } },
    ]);
    expect((await removeNow(id)).status).toBe(404);
  });

  it('is for admins of its organization', async () => {
    const { id } = await create();
    const elsewhere = `/api/v1/orgs/globex/provider-profiles/${id}`;
    expect((await remove(id, member)).status).toBe(403);
    expect((await admin.call('DELETE', elsewhere)).status).toBe(404);
    expect((await admin.post(`${elsewhere}/remove-now`)).status).toBe(404);
    expect(await rowOf(id)).toBeDefined();
  });

  it('says whether credentials were ever replaced', async () => {
    const { id, credentialsReplaced } = await enabled();
    expect(credentialsReplaced).toBe(false);
    await act(id, 'versions', { credentials: { apiKey: `${API_KEY} ` } });
    await act(id, 'validate');
    expect((await act(id, 'enable')).body.credentialsReplaced).toBe(true);
    expect((await list()).items.find((profile) => profile.id === id)?.credentialsReplaced).toBe(true);
  });

  it('lets a session start or the removal win, never both', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { id } = await enabled();
      const [started, removed] = await Promise.all([start(id), remove(id)]);
      expect([
        [201, 409],
        [404, 200],
      ]).toContainEqual([started.status, removed.status]);
    }
  });

  it('answers two removals at once with one success', async () => {
    const { id } = await enabled();
    await use(id);
    const answers = await Promise.all([remove(id), remove(id)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 404]);
  });

  it('keeps out a session, move, webhook or setting that waited for the removal', async () => {
    const { sessionId } = await use((await enabled()).id);
    const hook = (await addWebhook(null)).body;
    const lockProfile = (id: string) => (trx: Trx) => lockProviderProfileForRemoval(trx, api.acme, id);
    const attempts: [string, (id: string) => Promise<Answer<unknown>>][] = [
      ['start', start],
      ['move', (id) => admin.post(`${ORG}/sessions/${sessionId}/move`, { providerProfileId: id })],
      ['webhook', (id) => addWebhook(id)],
      [
        'changed webhook',
        (id) => admin.call('PATCH', `${ORG}/webhooks/${hook.id}`, { providerProfileId: id }),
      ],
    ];
    for (const [what, attempt] of attempts) {
      const { id } = await enabled();
      const { status } = await duringRemoval(id, lockProfile(id), () => attempt(id));
      expect(status, what).toBe(404);
    }
    const { id } = await enabled();
    const setting = await duringRemoval(id, lockSettings, () =>
      set([{ key: 'provider.defaultProfileId', value: id }]),
    );
    expect(setting.body.error.code).toBe('validation_failed');
    await removeWebhook(hook.id);
  });

  it('leaves settings that cannot name it again, but may keep its hourly rate', async () => {
    const erased = await enabled();
    const removed = await enabled();
    await use(removed.id);
    const RATES = 'usage.hourlyRateMicros';
    const history = async () =>
      (await admin.get<{ items: SettingsHistoryEntry[] }>(`${ORG}/settings/history?scope=organization`)).body
        .items;
    const rates = { [erased.id]: 1, [removed.id]: 2 };
    expect((await set([{ key: RATES, value: rates }])).status).toBe(200);
    const [withRates] = await history();
    await set([{ key: 'provider.allowedProfileIds', value: [removed.id] }]);
    const [withAllowed] = await history();
    await set([{ key: 'provider.allowedProfileIds', clear: true }]);
    expect((await remove(erased.id)).body).toEqual({ state: 'removed' });
    expect((await remove(removed.id)).body).toEqual({ state: 'removing' });

    for (const change of [
      { key: 'provider.defaultProfileId', value: removed.id },
      { key: 'provider.allowedProfileIds', value: [erased.id] },
      { key: RATES, value: { ...rates, [crypto.randomUUID()]: 3 } },
    ]) {
      expect((await set([change])).body.error.code, change.key).toBe('validation_failed');
      const preview = { scope: 'organization', changes: [change] };
      expect((await admin.post(`${ORG}/settings/preview`, preview)).body.error.code).toBe(
        'validation_failed',
      );
    }
    expect((await set([{ key: RATES, value: { ...rates, [erased.id]: 5 } }])).status).toBe(200);

    const back = { entryId: withAllowed?.id };
    for (const path of ['rollback', 'rollback/preview']) {
      expect((await admin.post(`${ORG}/settings/${path}`, back)).body.error.code).toBe('validation_failed');
    }
    // The rates that were there before still explain old costs.
    await set([{ key: RATES, clear: true }]);
    expect((await set([{ key: RATES, value: rates }])).body.error.code).toBe('validation_failed');
    const undo = { entryId: withRates?.id };
    expect((await admin.post(`${ORG}/settings/rollback/preview`, undo)).status).toBe(200);
    expect((await admin.post(`${ORG}/settings/rollback`, undo)).status).toBe(200);
    await set([{ key: RATES, clear: true }]);
  });
});
