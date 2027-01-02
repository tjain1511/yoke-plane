import { randomUUID } from 'node:crypto';
import type { ErrorEnvelope, Session, SessionConnectorView } from '@yoke/contracts';
import { ConnectorDetail, ConnectorList, ConnectorView } from '@yoke/contracts';
import { recordConnectorTools, withTenant } from '@yoke/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';
import { bootMachine, RawRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
/** Every credential that is ever stored contains this. */
const MARK = 'synthetic-connector-secret';

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
let viewer: TestBrowser;
/** Bodies of every answer, to look for credentials at the end. */
const answers: unknown[] = [];

beforeAll(async () => {
  api = await startTestApi();
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
  member2 = await api.browser('member2@example.test');
  viewer = await api.browser('viewer@example.test');
  // Also a member elsewhere, so that a refusal there is about the connector and not the role.
  await api.db.owner
    .updateTable('memberships')
    .set({ role: 'admin' })
    .where('organization_id', '=', api.globex.organizationId)
    .execute();
});
afterAll(() => api.close());

type Body<T> = T & ErrorEnvelope;
async function ask<T = object>(browser: TestBrowser, method: string, path: string, body?: object) {
  const answer = await browser.call<Body<T>>(method, path.startsWith('/api') ? path : `${ORG}${path}`, body, {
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
const http = (extra: object = {}) => ({
  name: `tool-${String(++count)}`,
  displayName: 'A tool',
  scope: 'organization',
  transport: 'http',
  url: 'https://mcp.example.test/mcp',
  auth: 'bearer_token',
  ...extra,
});
async function create(browser: TestBrowser, extra: object = {}) {
  const { status, body } = await ask(browser, 'POST', '/connectors', http(extra));
  expect(status, JSON.stringify(body)).toBe(201);
  return ConnectorDetail.parse(body);
}
/** As if the gateway had asked the server. */
const discover = (connectorId: string, tools: Record<string, object>) =>
  withTenant(api.db.app, api.acme, (trx) =>
    recordConnectorTools(trx, api.acme, {
      connectorId,
      tools: Object.entries(tools).map(([name, annotations]) => ({
        name,
        hash: name,
        definition: { name, inputSchema: { type: 'object' }, annotations },
      })),
      hash: 'h',
      now: api.clock.now(),
    }),
  );
const effects = ({ tools }: ConnectorDetail) =>
  Object.fromEntries(
    tools.map(({ name, effect, decidedBy, locked }) => [name, { effect, decidedBy, locked }]),
  );

describe('the catalogue', () => {
  it('creates a connector once per key, asks before every tool by default and audits it', async () => {
    const input = http();
    const key = randomUUID();
    const [first, second] = await Promise.all([
      admin.post<ConnectorDetail>(`${ORG}/connectors`, input, key),
      admin.post<ConnectorDetail>(`${ORG}/connectors`, input, key),
    ]);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.body.id).toBe(first.body.id);
    expect(ConnectorDetail.parse(first.body)).toMatchObject({
      name: input.name,
      scope: 'organization',
      status: 'active',
      credentialMode: 'per_user',
      policy: { defaultEffect: 'ask', allowReadOnly: false, locked: false },
      credential: null,
      needsCredential: true,
      manageable: true,
      discovery: { toolCount: 0, refreshedAt: null },
    });
    expect(await outcome(admin, 'POST', '/connectors', input)).toBe('409 conflict');
    const created = (await api.audit()).filter(({ action }) => action === 'connector.create');
    expect(created).toHaveLength(1);
    expect(created[0]?.detail).toMatchObject({ name: input.name, auth: 'bearer_token' });
  });

  it('refuses what this installation cannot do or does not allow', async () => {
    const command = { url: undefined, transport: 'stdio', command: 'node', args: [], auth: 'none' };
    expect(await outcome(admin, 'POST', '/connectors', http({ ...command, auth: 'oauth' }))).toBe(
      '501 not_implemented',
    );
    expect((await create(admin, { ...command, environment: { MODE: 'x' } })).environment).toEqual(['MODE']);
    expect(await outcome(member, 'POST', '/connectors', http({ ...command, scope: 'personal' }))).toBe(
      '400 validation_failed',
    );
    expect(await outcome(member, 'POST', '/connectors', http({ scope: 'personal', url: 'nonsense' }))).toBe(
      '400 validation_failed',
    );

    const strict = await startTestApi({
      env: { YOKE_ALLOW_STDIO_CONNECTORS: 'false', YOKE_ALLOW_PRIVATE_CONNECTORS: 'false' },
    });
    try {
      const boss = await strict.browser('admin@example.test');
      const refused = async (input: object) => {
        const { status, body } = await boss.post(`${ORG}/connectors`, input);
        return `${String(status)} ${body.error.code}`;
      };
      expect(await refused(http(command))).toBe('422 connector_not_allowed');
      expect(await refused(http({ url: 'http://mcp.example.test/mcp' }))).toBe('422 connector_not_allowed');
      expect((await boss.post(`${ORG}/connectors`, http())).status).toBe(201);
      const { body } = await boss.get(`${ORG}/connectors`);
      expect(ConnectorList.parse(body).offeredTransports).toEqual(['http']);
    } finally {
      await strict.close();
    }
  });

  it('shows everyone the shared connectors and only their owner the personal ones', async () => {
    const shared = await create(admin);
    const personal = await create(member, { scope: 'personal' });
    const list = async (browser: TestBrowser) => {
      const { body } = await ask<{ items: unknown[] }>(browser, 'GET', '/connectors');
      return body.items.map((item) => ConnectorView.parse(item).id);
    };
    expect(await list(member)).toEqual(expect.arrayContaining([shared.id, personal.id]));
    for (const browser of [admin, member2]) {
      expect(await list(browser)).toContain(shared.id);
      expect(await list(browser)).not.toContain(personal.id);
      for (const [method, path, body] of [
        ['GET', ''],
        ['PATCH', '', { displayName: 'x' }],
        ['DELETE', ''],
        ['PUT', '/credential', { credential: `${MARK}-x` }],
        ['PUT', '/tool-rules', { level: 'user', tool: 't', effect: 'allow' }],
        ['POST', '/refresh'],
      ] as const) {
        expect(await outcome(browser, method, `/connectors/${personal.id}${path}`, body)).toBe(
          '404 not_found',
        );
      }
    }
    // Two users can each have one with the same name.
    await create(member2, { scope: 'personal', name: personal.name });
    expect(await outcome(admin, 'GET', `/api/v1/orgs/globex/connectors/${shared.id}`)).toBe('404 not_found');
  });

  it('lets admins manage shared connectors, members their own, and viewers nothing', async () => {
    const { id } = await create(admin);
    const matrix = async (browser: TestBrowser) => ({
      list: await outcome(browser, 'GET', '/connectors'),
      createShared: await outcome(browser, 'POST', '/connectors', http()),
      createPersonal: await outcome(browser, 'POST', '/connectors', http({ scope: 'personal' })),
      update: await outcome(browser, 'PATCH', `/connectors/${id}`, { displayName: 'New name' }),
      connectorRule: await outcome(browser, 'PUT', `/connectors/${id}/tool-rules`, {
        level: 'connector',
        tool: 't',
        effect: 'deny',
      }),
      userRule: await outcome(browser, 'PUT', `/connectors/${id}/tool-rules`, {
        level: 'user',
        tool: 't',
        effect: 'ask',
      }),
      credential: await outcome(browser, 'PUT', `/connectors/${id}/credential`, { credential: `${MARK}-p` }),
      revoke: await outcome(browser, 'DELETE', `/connectors/${id}/credential`),
    });
    const all = {
      list: 'ok',
      createShared: 'ok',
      createPersonal: 'ok',
      update: 'ok',
      connectorRule: 'ok',
      userRule: 'ok',
      credential: 'ok',
      revoke: 'ok',
    };
    const no = '403 forbidden';
    expect(await matrix(admin)).toEqual(all);
    expect(await matrix(member)).toEqual({ ...all, createShared: no, update: no, connectorRule: no });
    expect(await matrix(viewer)).toEqual(Object.fromEntries(Object.keys(all).map((name) => [name, no])));
    expect(await outcome(member, 'DELETE', `/connectors/${id}`)).toBe(no);
    expect(await outcome(admin, 'DELETE', `/connectors/${id}`)).toBe('ok');
    expect(await outcome(admin, 'GET', `/connectors/${id}`)).toBe('404 not_found');
  });
});

describe('a new name', () => {
  it('is for people: rules, credentials and sessions stay, and so does what agents call it', async () => {
    const made = await create(admin, { displayName: 'tracker-2' });
    await discover(made.id, { read: {}, wipe: {} });
    await ask(member, 'PUT', `/connectors/${made.id}/credential`, { credential: `${MARK}-rename` });
    for (const [browser, rule] of [
      [admin, { level: 'connector', tool: 'wipe', effect: 'deny', locked: true }],
      [member, { level: 'user', tool: 'read', effect: 'allow' }],
    ] as const) {
      expect(await outcome(browser, 'PUT', `/connectors/${made.id}/tool-rules`, rule)).toBe('ok');
    }
    const session = await api.createSession(member, { connectorIds: [made.id] });
    const seen = async () => ConnectorDetail.parse((await ask(member, 'GET', `/connectors/${made.id}`)).body);
    const before = await seen();

    const renamed = await ask(admin, 'PATCH', `/connectors/${made.id}`, { displayName: '  Issue tracker ' });
    expect(renamed.body).toMatchObject({ name: made.name, displayName: 'Issue tracker' });
    expect(await seen()).toEqual({ ...before, displayName: 'Issue tracker' });
    expect(before).toMatchObject({ needsCredential: false });
    expect(
      (await ask<{ items: SessionConnectorView[] }>(member, 'GET', `/sessions/${session.id}/connectors`)).body
        .items,
    ).toMatchObject([{ id: made.id, name: made.name, displayName: 'Issue tracker', needsCredential: false }]);

    // The same name again is no change.
    await ask(admin, 'PATCH', `/connectors/${made.id}`, { displayName: 'Issue tracker' });
    const about = (await api.audit()).filter(({ detail }) =>
      JSON.stringify(detail).includes('Issue tracker'),
    );
    expect(about).toMatchObject([
      { action: 'connector.rename', detail: { from: 'tracker-2', to: 'Issue tracker' } },
    ]);
  });

  it('follows the rules of the first one, and never touches the short name', async () => {
    const { id, name } = await create(member, { scope: 'personal' });
    const patch = (body: object, browser = member) => outcome(browser, 'PATCH', `/connectors/${id}`, body);
    for (const displayName of ['', '   ', 'x'.repeat(121), null]) {
      expect(await patch({ displayName })).toBe('400 validation_failed');
    }
    expect(await patch({ name: 'other' })).toBe('400 validation_failed');
    // As when it is added: the short name tells two with one name apart.
    const { displayName } = await create(member, { scope: 'personal', displayName: 'Taken' });
    expect(await patch({ displayName })).toBe('ok');
    expect(await patch({ displayName: 'Theirs' }, admin)).toBe('404 not_found');
    expect((await ask(member, 'GET', `/connectors/${id}`)).body).toMatchObject({ name, displayName });
  });
});

describe('credentials', () => {
  it('belong to one user each, and only their fingerprint is shown', async () => {
    const { id } = await create(admin);
    const put = async (browser: TestBrowser, value: string) =>
      ConnectorDetail.parse(
        (await ask(browser, 'PUT', `/connectors/${id}/credential`, { credential: value })).body,
      );
    const mine = await put(member, `${MARK}-1`);
    expect(mine).toMatchObject({ needsCredential: false, credential: { version: 1 } });
    expect(ConnectorDetail.parse((await ask(member2, 'GET', `/connectors/${id}`)).body)).toMatchObject({
      needsCredential: true,
      credential: null,
    });
    const rotated = await put(member, `${MARK}-2`);
    expect(rotated.credential?.version).toBe(2);
    expect(rotated.credential?.fingerprint).not.toBe(mine.credential?.fingerprint);
    await put(member2, `${MARK}-3`);

    const { body } = await ask(member, 'DELETE', `/connectors/${id}/credential`);
    expect(body).toMatchObject({ credential: null, needsCredential: true });
    expect((await ask(member2, 'GET', `/connectors/${id}`)).body).toMatchObject({ needsCredential: false });
    expect(await outcome(member, 'DELETE', `/connectors/${id}/credential`)).toBe('ok');
  });

  it('of the organization are set by admins, and seen by members as present', async () => {
    const { id } = await create(admin, { credentialMode: 'shared' });
    const credential = { credential: `${MARK}-shared` };
    expect(await outcome(member, 'PUT', `/connectors/${id}/credential`, credential)).toBe('403 forbidden');
    expect(await outcome(admin, 'PUT', `/connectors/${id}/credential`, credential)).toBe('ok');
    expect((await ask(member, 'GET', `/connectors/${id}`)).body).toMatchObject({ needsCredential: false });
    expect(await outcome(member, 'DELETE', `/connectors/${id}/credential`)).toBe('403 forbidden');
    // Changing the mode never turns the one into the other.
    await ask(admin, 'PATCH', `/connectors/${id}`, { credentialMode: 'per_user' });
    expect((await ask(member, 'GET', `/connectors/${id}`)).body).toMatchObject({ needsCredential: true });
    const personal = await create(member, { scope: 'personal' });
    expect(await outcome(member, 'PATCH', `/connectors/${personal.id}`, { credentialMode: 'shared' })).toBe(
      '400 validation_failed',
    );
  });

  it('are deleted with their connector', async () => {
    const { id } = await create(admin);
    const put = await ask(member, 'PUT', `/connectors/${id}/credential`, { credential: `${MARK}-gone` });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const active = async () =>
      (await api.db.owner.selectFrom('secrets').select('id').where('revoked_at', 'is', null).execute())
        .length;
    const before = await active();
    expect((await ask(admin, 'DELETE', `/connectors/${id}`)).status).toBe(204);
    expect(await active()).toBe(before - 1);
  });

  it('are not taken by connectors that use none', async () => {
    const { id } = await create(admin, { auth: 'none' });
    const credential = { credential: `${MARK}-n` };
    expect(await outcome(admin, 'PUT', `/connectors/${id}/credential`, credential)).toBe(
      '400 validation_failed',
    );
  });
});

describe('policy', () => {
  it('combines the default, read-only tools, and rules of the connector and the user', async () => {
    const { id } = await create(admin);
    await discover(id, { read: { readOnlyHint: true }, write: {}, wipe: {} });
    const detail = async (browser: TestBrowser) =>
      ConnectorDetail.parse((await ask(browser, 'GET', `/connectors/${id}`)).body);
    const rule = (browser: TestBrowser, input: object) =>
      outcome(browser, 'PUT', `/connectors/${id}/tool-rules`, input);

    expect(effects(await detail(member))['read']).toEqual({
      effect: 'ask',
      decidedBy: 'default',
      locked: false,
    });
    await ask(admin, 'PATCH', `/connectors/${id}`, {
      policy: { defaultEffect: 'ask', allowReadOnly: true, locked: false },
    });
    expect(await rule(admin, { level: 'connector', tool: 'wipe', effect: 'deny', locked: true })).toBe('ok');
    expect(await rule(member, { level: 'user', tool: 'write', effect: 'allow' })).toBe('ok');
    expect(await rule(member, { level: 'user', tool: 'wipe', effect: 'allow' })).toBe('ok');
    expect(effects(await detail(member))).toEqual({
      read: { effect: 'allow', decidedBy: 'read_only', locked: false },
      write: { effect: 'allow', decidedBy: 'user', locked: false },
      wipe: { effect: 'deny', decidedBy: 'connector', locked: true },
    });
    expect(effects(await detail(member2))['write']).toMatchObject({ effect: 'ask' });
    // A rule goes away with null.
    await rule(member, { level: 'user', tool: 'write', effect: null });
    expect(effects(await detail(member))['write']).toMatchObject({ effect: 'ask', decidedBy: 'default' });
    expect(await rule(admin, { level: 'connector', tool: 'x', effect: 'allow', locked: true })).toBe(
      '400 validation_failed',
    );
  });
});

describe('the rule for a tool of a personal connector', () => {
  it('is saved by its owner, one for each tool, and shown with what happens in each mode', async () => {
    const { id } = await create(member, { scope: 'personal' });
    await discover(id, { read: { readOnlyHint: true }, trash: {} });
    const toolOf = async (name: string) => {
      const { tools } = ConnectorDetail.parse((await ask(member, 'GET', `/connectors/${id}`)).body);
      return tools.find((tool) => tool.name === name);
    };
    const save = (rule: object) =>
      outcome(member, 'PUT', `/connectors/${id}/tool-rules`, { tool: 'trash', ...rule });
    expect(await toolOf('trash')).toMatchObject({
      ...{ effect: 'ask', decidedBy: 'default', rules: { connector: null, user: null } },
      modes: { plan: 'deny', ask: 'ask', auto: 'ask' },
    });
    expect((await toolOf('read'))?.modes).toEqual({ plan: 'ask', ask: 'ask', auto: 'ask' });
    for (const effect of ['deny', 'ask', 'allow'] as const) {
      expect(await save({ level: 'connector', effect })).toBe('ok');
      expect(await toolOf('trash')).toMatchObject({
        ...{ effect, decidedBy: 'connector', rules: { connector: { effect }, user: null } },
        modes: { plan: 'deny', ask: effect, auto: effect },
      });
    }
    // Sent as the person's own it is the same rule, and not a second one that the page does not show.
    expect(await save({ level: 'user', effect: 'ask' })).toBe('ok');
    expect(await toolOf('trash')).toMatchObject({
      ...{ effect: 'ask', rules: { connector: { effect: 'ask' }, user: null } },
    });
    expect(await save({ level: 'user', effect: null })).toBe('ok');
    expect(await toolOf('trash')).toMatchObject({ rules: { connector: null, user: null } });
  });
});

describe('connectors of a session', () => {
  const connectorsOf = async (browser: TestBrowser, sessionId: string) =>
    (await ask<{ items: SessionConnectorView[] }>(browser, 'GET', `/sessions/${sessionId}/connectors`)).body
      .items;

  it('are chosen at its creation and changed later, by its owner only', async () => {
    const [one, two] = [await create(admin), await create(admin)];
    const personal = await create(member, { scope: 'personal' });
    const session = await api.createSession(member, { connectorIds: [one.id, personal.id] });
    expect((await connectorsOf(member, session.id)).map(({ id }) => id).sort()).toEqual(
      [one.id, personal.id].sort(),
    );
    const put = (browser: TestBrowser, connectorIds: string[]) =>
      outcome(browser, 'PUT', `/sessions/${session.id}/connectors`, { connectorIds });
    // An admin sees the session, but its connectors act for its owner.
    expect(await connectorsOf(admin, session.id)).toHaveLength(2);
    expect(await put(admin, [])).toBe('403 forbidden');
    expect(await put(member2, [])).toBe('404 not_found');
    expect(await put(member, [two.id, one.id])).toBe('ok');
    expect(await put(member, [two.id, randomUUID()])).toBe('404 not_found');
    expect((await connectorsOf(member, session.id)).map(({ id }) => id).sort()).toEqual(
      [one.id, two.id].sort(),
    );
    const changes = (await api.audit()).filter(({ action }) => action === 'session.connectors');
    expect(changes.at(-1)?.detail).toEqual({ granted: [two.id], revoked: [personal.id] });
  });

  it('never include a personal connector of somebody else, a disabled one or two with one name', async () => {
    const theirs = await create(member2, { scope: 'personal' });
    const session = (connectorIds: string[]) =>
      outcome(member, 'POST', '/sessions', { projectId: api.acme.projectId, harness: 'fake', connectorIds });
    expect(await session([theirs.id])).toBe('404 not_found');
    const off = await create(admin);
    await ask(admin, 'PATCH', `/connectors/${off.id}`, { status: 'disabled' });
    expect(await session([off.id])).toBe('422 connector_not_allowed');
    const shared = await create(admin);
    const mine = await create(member, { scope: 'personal', name: shared.name });
    expect(await session([shared.id, mine.id])).toBe('409 conflict');
    expect(await session([mine.id])).toBe('ok');
  });

  it('tell whether the owner still has to add a credential, whoever looks', async () => {
    const one = await create(admin);
    const session: Session = await api.createSession(member, { connectorIds: [one.id] });
    await ask(admin, 'PUT', `/connectors/${one.id}/credential`, { credential: `${MARK}-admin` });
    expect(await connectorsOf(admin, session.id)).toMatchObject([{ needsCredential: true }]);
    await ask(member, 'PUT', `/connectors/${one.id}/credential`, { credential: `${MARK}-m` });
    expect(await connectorsOf(admin, session.id)).toMatchObject([{ needsCredential: false }]);
  });

  it('reach the turn as one address, with the gateway in charge of asking', async () => {
    const one = await create(admin);
    const start = async (connectorIds: string[]) => {
      const session = await api.createSession(member, { firstMessage: 'hello', connectorIds });
      const { token } = await bootMachine(api, session.id);
      const runtime = await RawRuntime.connect(api, token);
      const frame = await runtime.next('turn.start');
      runtime.drop();
      return { session, frame };
    };
    const without = await start([]);
    expect(without.frame).toMatchObject({
      gatewayUrl: null,
      toolRules: [{ server: '*', tool: '*', effect: 'allow' }],
    });
    const { session, frame } = await start([one.id]);
    const url = new URL(frame.gatewayUrl ?? '');
    expect(`${url.origin}${url.pathname}`).toBe(`http://127.0.0.1:9/mcp/v1/sessions/${session.id}`);
    const token = url.searchParams.get('token') ?? '';
    expect(token.length).toBeGreaterThan(30);
    expect(frame.toolRules).toEqual([
      { server: '*', tool: '*', effect: 'allow' },
      { server: 'yoke', tool: '*', effect: 'allow' },
    ]);
    expect(api.logs.join('')).not.toContain(token);
  });
});

it('shows as a problem of the connector when the gateway cannot be reached', async () => {
  const { id } = await create(admin, { auth: 'none' });
  const { status, body } = await ask<ConnectorDetail>(member, 'POST', `/connectors/${id}/refresh`);
  expect(status).toBe(200);
  expect(body.discovery.problem).toBe('the connector gateway cannot be reached');
  const audit = (await api.audit()).filter(({ action }) => action === 'connector.refresh');
  expect(audit.at(-1)).toMatchObject({ outcome: 'failed' });
});

// Runs last, over everything the tests above did.
it('never returns, logs or stores a credential in the clear', async () => {
  expect(answers.length).toBeGreaterThan(80);
  expect(JSON.stringify(answers)).not.toContain(MARK);
  expect(api.logs.join('')).not.toContain(MARK);
  for (const table of [
    'audit_log',
    'connectors',
    'connector_credentials',
    'secrets',
    'idempotency_keys',
  ] as const) {
    const rows = await api.db.owner.selectFrom(table).selectAll().execute();
    expect(rows.length, table).toBeGreaterThan(0);
    expect(JSON.stringify(rows), table).not.toContain(MARK);
  }
});
