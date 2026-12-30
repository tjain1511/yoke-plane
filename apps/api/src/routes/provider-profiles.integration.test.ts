import { type ComputeAdapter, computeAdapters } from '@yoke/compute-adapters';
import { API_KEY, FakeDaytona } from '@yoke/compute-adapters/testing/daytona';
import {
  ProviderProfileDetail,
  ProviderProfileList,
  type ProviderProfileView,
  type Session,
} from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { machineAddresses } from '../config.ts';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';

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
    await act(id, 'validate');
    expect((await act(id, 'enable')).body).toMatchObject({ version: 2, capabilities: { harnesses: [] } });
    // Back to an earlier version.
    expect((await act(id, 'enable', { version: 1 })).body.version).toBe(1);
    expect((await act(id, 'enable', { version: 9 })).status).toBe(404);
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
    expect((await member.get(`${PROFILES}/${id}`)).status).toBe(200);
    const elsewhere = `/api/v1/orgs/globex/provider-profiles/${id}`;
    expect((await admin.get(elsewhere)).status).toBe(404);
    for (const action of ['validate', 'enable', 'disable']) {
      expect((await admin.post(`${elsewhere}/${action}`)).status, action).toBe(404);
    }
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
