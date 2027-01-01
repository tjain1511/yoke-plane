import { randomUUID } from 'node:crypto';
import type { ErrorEnvelope, Me } from '@yoke/contracts';
import { SecretBindingView, SecretSourceView, SessionSecretBindingList } from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';

const ORG = '/api/v1/orgs/acme';
/** Every credential that is ever stored contains this. */
const MARK = 'synthetic-source-secret';

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let viewer: TestBrowser;
/** Bodies of every answer, to look for credentials at the end. */
const answers: unknown[] = [];
beforeAll(async () => {
  api = await startTestApi();
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
  viewer = await api.browser('viewer@example.test');
});
afterAll(() => api.close());

async function ask<T = object>(browser: TestBrowser, method: string, path: string, body?: object) {
  const answer = await browser.call<T & ErrorEnvelope>(method, `${ORG}${path}`, body, {
    'idempotency-key': randomUUID(),
  });
  answers.push(answer.body);
  return answer;
}
/** `403 forbidden`, for example. `ok` when it was not refused. */
async function outcome(browser: TestBrowser, method: string, path: string, body?: object) {
  const answer = await ask(browser, method, path, body);
  return answer.status < 400 ? 'ok' : `${String(answer.status)} ${answer.body.error.code}`;
}

let count = 0;
const fixed = (extra: object = {}) => ({
  name: `source-${String(++count)}`,
  config: { kind: 'static' },
  credential: { value: `${MARK}-value` },
  ...extra,
});
const VAULT = { kind: 'vault', address: 'http://127.0.0.1:9', auth: 'token', engine: 'kv2', path: 'app' };
const vault = (extra: object = {}) =>
  fixed({ config: { ...VAULT, ...extra }, credential: { token: `${MARK}-token` } });
const create = async (input: object = fixed()) =>
  SecretSourceView.parse((await ask(admin, 'POST', '/secret-sources', input)).body);
const environment = (...names: string[]) => ({
  type: 'environment',
  variables: Object.fromEntries(names.map((name) => [name, 'value'])),
});
const binding = (sourceId: string, name: string, extra: object = {}) => ({
  sourceId,
  mode: 'always',
  delivery: environment(name),
  ...extra,
});
const bind = async (input: object) =>
  SecretBindingView.parse((await ask(admin, 'POST', '/secret-bindings', input)).body);

describe('secret sources', () => {
  it('keep their credential to themselves', async () => {
    const source = await create(vault());
    expect(source).toMatchObject({
      projectId: null,
      status: 'active',
      version: 1,
      bindings: 0,
      config: { ...VAULT, authMount: 'approle', mount: 'secret' },
      credential: { version: 1 },
      validation: { checkedAt: null, problem: null },
    });
    const path = `/secret-sources/${source.id}`;
    const { body: checked } = await ask(admin, 'POST', `${path}/validate`);
    expect(checked).toMatchObject({
      validation: { problem: 'Vault did not answer: it cannot be reached' },
    });
    // A new address needs the credential again, so no stored one ever goes to it.
    const config = { ...VAULT, address: 'http://127.0.0.1:10' };
    expect(await outcome(admin, 'PUT', `${path}/configuration`, { config })).toBe('400 validation_failed');
    const credential = { token: `${MARK}-other` };
    const { body: changed } = await ask(admin, 'PUT', `${path}/configuration`, { config, credential });
    expect(changed).toMatchObject({ version: 2, config, validation: { checkedAt: null, problem: null } });
    const other = { config: { kind: 'static' }, credential: { value: MARK } };
    expect(await outcome(admin, 'PUT', `${path}/configuration`, other)).toBe('409 conflict');

    expect(await outcome(admin, 'DELETE', path)).toBe('ok');
    expect(await outcome(admin, 'GET', path)).toBe('404 not_found');
    const left = await api.db.owner
      .selectFrom('secrets')
      .select('id')
      .where('kind', '=', 'secret_source')
      .where('name', '=', source.name)
      .where('revoked_at', 'is', null)
      .execute();
    expect(left).toEqual([]);
  });

  it('have one name in their scope', async () => {
    const { name } = await create();
    expect(await outcome(admin, 'POST', '/secret-sources', fixed({ name }))).toBe('409 conflict');
    const inProject = fixed({ name, projectId: api.acme.projectId });
    expect(await outcome(admin, 'POST', '/secret-sources', inProject)).toBe('ok');
    const { id } = await create();
    expect(await outcome(admin, 'PATCH', `/secret-sources/${id}`, { name })).toBe('409 conflict');
  });

  it('are for admins, and their bindings for members to see and to choose', async () => {
    const { id } = await create();
    const offered = await bind(binding(id, 'APP_OFFERED', { mode: 'optional' }));
    const attempts = async (browser: TestBrowser) => ({
      list: await outcome(browser, 'GET', '/secret-sources'),
      get: await outcome(browser, 'GET', `/secret-sources/${id}`),
      create: await outcome(browser, 'POST', '/secret-sources', fixed()),
      validate: await outcome(browser, 'POST', `/secret-sources/${id}/validate`),
      bind: await outcome(browser, 'POST', '/secret-bindings', binding(id, 'APP_X', { mode: 'optional' })),
      bindings: await outcome(browser, 'GET', '/secret-bindings'),
    });
    const no = '403 forbidden';
    const nothing = { list: no, get: no, create: no, validate: no, bind: no };
    expect(await attempts(admin)).toEqual({
      list: 'ok',
      get: 'ok',
      create: 'ok',
      validate: 'ok',
      bind: 'ok',
      bindings: 'ok',
    });
    // The list has only their own.
    expect(await attempts(member)).toEqual({ ...nothing, list: 'ok', bindings: 'ok' });
    expect(await attempts(viewer)).toEqual({ ...nothing, bindings: no });
    for (const [method, path] of [
      ['PATCH', `/secret-sources/${id}`],
      ['PUT', `/secret-sources/${id}/configuration`],
      ['DELETE', `/secret-sources/${id}`],
      ['DELETE', `/secret-bindings/${offered.id}`],
    ] as const) {
      expect(await outcome(member, method, path, {}), path).toBe(no);
    }
  });

  it('cannot have a private address unless the operator allows it', async () => {
    const strict = await startTestApi({ env: { YOKE_ALLOW_PRIVATE_SECRET_SOURCES: 'false' } });
    try {
      const boss = await strict.browser('admin@example.test');
      for (const address of ['http://vault.example.test', 'https://127.0.0.1', 'https://169.254.169.254']) {
        const answer = await boss.post(`${ORG}/secret-sources`, vault({ address }));
        expect(answer, address).toMatchObject({
          status: 400,
          body: { error: { code: 'validation_failed' } },
        });
      }
    } finally {
      await strict.close();
    }
  });
});

describe('personal sources', () => {
  const personal = (extra: object = {}) => fixed({ scope: 'personal', ...extra });
  const mine = async (browser = member) =>
    SecretSourceView.parse((await ask(browser, 'POST', '/secret-sources', personal())).body);
  const idsOf = async (browser: TestBrowser, path: string) =>
    (await ask<{ items: { id: string }[] }>(browser, 'GET', path)).body.items.map(({ id }) => id);

  it('are for their owner alone', async () => {
    const source = await mine();
    const path = `/secret-sources/${source.id}`;
    expect(source).toMatchObject({ scope: 'personal', projectId: null });
    const own = SecretBindingView.parse(
      (await ask(member, 'POST', '/secret-bindings', binding(source.id, 'APP_MINE'))).body,
    );
    expect(own.source.scope).toBe('personal');
    expect(await idsOf(member, '/secret-sources')).toEqual([source.id]);
    expect(await idsOf(member, '/secret-bindings')).toContain(own.id);
    // Administrators neither see it nor give it to anybody.
    expect(await idsOf(admin, '/secret-sources')).not.toContain(source.id);
    expect(await idsOf(admin, '/secret-bindings')).not.toContain(own.id);
    for (const [method, address, body] of [
      ['GET', path, undefined],
      ['PATCH', path, { name: 'x' }],
      ['PUT', `${path}/configuration`, { config: { kind: 'static' }, credential: { value: MARK } }],
      ['POST', `${path}/validate`, undefined],
      ['DELETE', path, undefined],
      ['POST', '/secret-bindings', binding(source.id, 'APP_THEIRS')],
      ['DELETE', `/secret-bindings/${own.id}`, undefined],
    ] as const) {
      expect(await outcome(admin, method, address, body), `${method} ${address}`).toBe('404 not_found');
    }
    // Only sessions of the owner get it.
    const [ours, theirs] = [await api.createSession(member), await api.createSession(admin)];
    expect(await idsOf(member, `/sessions/${ours.id}/secret-bindings`)).toContain(own.id);
    expect(await idsOf(admin, `/sessions/${theirs.id}/secret-bindings`)).not.toContain(own.id);
    const choice = SecretBindingView.parse(
      (await ask(member, 'POST', '/secret-bindings', binding(source.id, 'APP_PICK', { mode: 'optional' })))
        .body,
    );
    const choose = (browser: TestBrowser, sessionId: string) =>
      outcome(browser, 'PUT', `/sessions/${sessionId}/secret-bindings`, { bindingIds: [choice.id] });
    expect(await choose(admin, theirs.id)).toBe('404 not_found');
    expect(await choose(member, ours.id)).toBe('ok');
    expect(await outcome(member, 'POST', `${path}/validate`)).toBe('ok');
    expect(await outcome(member, 'DELETE', path)).toBe('ok');
  });

  it('are of kinds that lead to no address a member enters', async () => {
    const add = (input: object, browser = member) => outcome(browser, 'POST', '/secret-sources', input);
    const secret = { config: VAULT, credential: { token: `${MARK}-token` } };
    expect(await add(personal(secret))).toBe('400 validation_failed');
    expect(await add(personal({ projectId: api.acme.projectId }))).toBe('400 validation_failed');
    expect(await add(personal(), viewer)).toBe('403 forbidden');
    // Everybody has their own names.
    const { name } = await mine();
    expect(await add(personal({ name }))).toBe('409 conflict');
    expect(await add(personal({ name }), admin)).toBe('ok');
    expect(await add(fixed({ name }), admin)).toBe('ok');
  });

  it('end when the settings say so, and with the membership', async () => {
    const set = (change: object) =>
      ask(admin, 'PUT', '/settings', { scope: 'organization', changes: [change] });
    const key = 'connections.allowPersonal';
    await set({ key, value: false });
    expect(await outcome(member, 'POST', '/secret-sources', personal())).toBe('422 not_allowed_by_policy');
    await set({ key, clear: true });

    const leaving = await api.browser('member2@example.test');
    const source = await mine(leaving);
    const { user } = (await leaving.get<Me>('/api/v1/me')).body;
    expect(await outcome(admin, 'DELETE', `/members/${user.id}`)).toBe('ok');
    const left = await api.db.owner
      .selectFrom('secret_sources as s')
      .innerJoin('secrets as c', 'c.id', 's.credential_secret_id')
      .select(['s.removed_at', 'c.revoked_at'])
      .where('s.id', '=', source.id)
      .executeTakeFirstOrThrow();
    expect([left.removed_at, left.revoked_at]).not.toContain(null);
  });
});

describe('sources without a stored credential', () => {
  const ROLE = { kind: 'aws_role', region: 'eu-west-1', roleArn: 'arn:aws:iam::111122223333:role/agents' };

  it('take none, and lose the old one when they come to it', async () => {
    const credential = { accessKeyId: 'AKIASYNTHETIC', secretAccessKey: `${MARK}-key` };
    const trusting = { ...ROLE, auth: 'web_identity' };
    expect(await outcome(admin, 'POST', '/secret-sources', fixed({ config: trusting, credential }))).toBe(
      '400 validation_failed',
    );
    const source = await create(fixed({ config: ROLE, credential }));
    expect(source.identity).toBeNull();
    const path = `/secret-sources/${source.id}/configuration`;
    expect(await outcome(admin, 'PUT', path, { config: ROLE })).toBe('400 validation_failed');
    const changed = await ask(admin, 'PUT', path, { config: trusting });
    expect(changed.body).toMatchObject({ credential: null, identity: { audience: 'sts.amazonaws.com' } });
    const left = await api.db.owner
      .selectFrom('secrets')
      .select('id')
      .where('name', '=', source.name)
      .where('revoked_at', 'is', null)
      .execute();
    expect(left).toEqual([]);
  });

  it('publish only the public half of their key', async () => {
    const { body } = await admin.get<{ keys: object[] }>('/api/v1/identity/keys');
    expect(body.keys.map((key) => Object.keys(key).sort())).toEqual([['alg', 'e', 'kid', 'kty', 'n', 'use']]);
  });

  it('give a token of Vault only where there is one', async () => {
    const [plain, tokens] = [await create(), await create(vault({ engine: 'none', path: undefined }))];
    const delivery = { type: 'vault_token' };
    const give = (sourceId: string, how: object) =>
      outcome(admin, 'POST', '/secret-bindings', { sourceId, mode: 'optional', delivery: how });
    expect(await give(plain.id, delivery)).toBe('400 validation_failed');
    expect(await give(tokens.id, environment('APP_TOKEN'))).toBe('400 validation_failed');
    expect(await give(tokens.id, { type: 'environment', variables: { APP: '@token' } })).toBe(
      '400 validation_failed',
    );
    expect(await give(tokens.id, delivery)).toBe('ok');
  });
});

describe('secret bindings', () => {
  it('say without doubt which source sets a variable', async () => {
    const [first, second] = [await create(), await create()];
    await bind(binding(first.id, 'APP_ONE'));
    expect(await outcome(admin, 'POST', '/secret-bindings', binding(second.id, 'APP_ONE'))).toBe(
      '409 conflict',
    );
    const inProject = binding(second.id, 'APP_ONE', { projectId: api.acme.projectId });
    expect(await outcome(admin, 'POST', '/secret-bindings', inProject)).toBe('ok');
    expect(await outcome(admin, 'POST', '/secret-bindings', inProject)).toBe('409 conflict');
  });

  it('fit their source', async () => {
    const source = await create();
    const refused = async (extra: object) =>
      outcome(admin, 'POST', '/secret-bindings', { ...binding(source.id, 'APP_TWO'), ...extra });
    expect([
      await refused({ delivery: { type: 'aws_container' } }),
      await refused({ delivery: { type: 'environment', variables: { APP_TWO: 'password' } } }),
      await refused({ delivery: environment('ANTHROPIC_API_KEY') }),
      await refused({ sourceId: randomUUID() }),
      await refused({ projectId: api.globex.projectId }),
    ]).toEqual([
      '400 validation_failed',
      '400 validation_failed',
      '400 validation_failed',
      '404 not_found',
      '404 not_found',
    ]);
    // One of a project is for that project, also when the binding does not say so.
    const own = await create(fixed({ projectId: api.acme.projectId }));
    expect((await bind(binding(own.id, 'APP_THREE'))).projectId).toBe(api.acme.projectId);
  });

  it('are chosen for a session by its owner, among the optional ones', async () => {
    const [one, two] = [await create(), await create()];
    const always = await bind(binding(one.id, 'APP_ALWAYS'));
    const first = await bind(binding(one.id, 'APP_CHOICE', { mode: 'optional' }));
    const second = await bind(binding(two.id, 'APP_CHOICE', { mode: 'optional' }));
    const choices = async () =>
      (await api.audit()).filter(({ action }) => action === 'session.secret_bindings').length;
    const before = await choices();
    const session = await api.createSession(member, { secretBindingIds: [first.id] });
    const path = `/sessions/${session.id}/secret-bindings`;
    const listed = SessionSecretBindingList.parse((await ask(member, 'GET', path)).body).items;
    expect(listed.filter(({ chosen }) => chosen).map(({ id }) => id)).toEqual([first.id]);
    expect(listed.map(({ id }) => id)).toContain(always.id);
    expect(listed.map(({ id }) => id)).not.toContain(second.id);

    const choose = (browser: TestBrowser, ...bindingIds: string[]) =>
      outcome(browser, 'PUT', path, { bindingIds });
    expect(await choose(member, first.id, second.id)).toBe('409 conflict');
    expect(await choose(member, always.id)).toBe('404 not_found');
    expect(await choose(member, first.id, first.id)).toBe('400 validation_failed');
    expect(await choose(admin, second.id)).toBe('403 forbidden');
    expect(await choose(viewer, second.id)).toBe('403 forbidden');
    expect(await choose(member, second.id)).toBe('ok');

    // A disabled one cannot be chosen, and stays where it was.
    await ask(admin, 'PATCH', `/secret-sources/${two.id}`, { status: 'disabled' });
    expect(await choose(member, second.id)).toBe('ok');
    expect(await choose(member)).toBe('ok');
    expect(await choose(member, second.id)).toBe('409 conflict');
    expect((await choices()) - before).toBe(3);
  });

  it('are left out of a session by its owner, unless sessions need them', async () => {
    const [free, needed] = [await create(), await create(fixed({ required: true }))];
    expect([free.required, needed.required]).toEqual([false, true]);
    const offered = await bind(binding(free.id, 'APP_LEAVE'));
    const fixture = await bind(binding(needed.id, 'APP_NEEDED'));
    const session = await api.createSession(member, { leftOutSecretBindingIds: [offered.id] });
    const path = `/sessions/${session.id}/secret-bindings`;
    const read = async () => {
      const { items, leftOut } = SessionSecretBindingList.parse((await ask(member, 'GET', path)).body);
      const has = (list: { id: string }[]) => list.some(({ id }) => id === offered.id);
      return { counts: has(items), leftOut: has(leftOut) };
    };
    expect(await read()).toEqual({ counts: false, leftOut: true });
    const leave = (browser: TestBrowser, ...leftOutBindingIds: string[]) =>
      outcome(browser, 'PUT', path, { bindingIds: [], leftOutBindingIds });
    // Who only chooses among the optional ones changes nothing about it.
    expect(await outcome(member, 'PUT', path, { bindingIds: [] })).toBe('ok');
    expect((await read()).leftOut).toBe(true);
    expect(await leave(member)).toBe('ok');
    expect(await read()).toEqual({ counts: true, leftOut: false });
    expect(await leave(member, fixture.id)).toBe('409 conflict');
    expect(await leave(member, randomUUID())).toBe('404 not_found');
    expect(await leave(admin, offered.id)).toBe('403 forbidden');
    expect(await leave(viewer, offered.id)).toBe('403 forbidden');
    expect(await leave(member, offered.id)).toBe('ok');
    const last = (await api.audit()).findLast(({ action }) => action === 'session.secret_bindings');
    expect(last?.detail).toMatchObject({ leftOut: [offered.id], restored: [] });

    // Only who manages it says that sessions need it, and then it counts again.
    const change = (browser: TestBrowser) =>
      outcome(browser, 'PATCH', `/secret-sources/${free.id}`, { required: true });
    expect(await change(member)).toBe('403 forbidden');
    expect(await change(admin)).toBe('ok');
    expect(await read()).toEqual({ counts: true, leftOut: false });
    expect((await api.audit()).some(({ action }) => action === 'secret_source.require')).toBe(true);
    for (const { id } of [free, needed]) await ask(admin, 'DELETE', `/secret-sources/${id}`);
  });
});

it('never showed a credential to anybody', async () => {
  const written = JSON.stringify(answers) + JSON.stringify(await api.audit()) + api.logs.join('');
  expect(written).toContain('secret_source.create');
  expect(written).not.toContain(MARK);
});
