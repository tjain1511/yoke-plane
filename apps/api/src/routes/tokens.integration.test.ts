import {
  ApiTokenView,
  type AuditEntry,
  CreatedApiToken,
  type Me,
  type Organization,
  type Project,
  type Session,
  type TokenScope,
} from '@yoke/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { TestEventSource } from '../testing/event-source.ts';

const ORG = '/api/v1/orgs/acme';
const PER_TOKEN = 20;

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let viewer: TestBrowser;
beforeAll(async () => {
  api = await startTestApi({
    env: { YOKE_API_TOKEN_RATE_PER_MINUTE: String(PER_TOKEN), YOKE_API_ORGANIZATION_RATE_PER_MINUTE: '1000' },
  });
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
  viewer = await api.browser('viewer@example.test');
});
beforeEach(() => api.db.owner.deleteFrom('rate_limits').execute());
afterAll(() => api.close());

const SESSION_SCOPES: TokenScope[] = ['session.create', 'session.read_own', 'session.message', 'session.end'];
const service = (extra: object = {}) => ({ name: 'CI', role: 'member', scopes: SESSION_SCOPES, ...extra });
const personal = (extra: object = {}) => ({
  organizationId: api.acme.organizationId,
  name: 'Laptop',
  scopes: SESSION_SCOPES,
  ...extra,
});
async function create(browser: TestBrowser, path: string, body: object): Promise<CreatedApiToken> {
  const answer = await browser.post(path, body);
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return CreatedApiToken.strict().parse(answer.body);
}
const serviceToken = (extra: object = {}) => create(admin, `${ORG}/tokens`, service(extra));
const personalToken = (extra: object = {}, browser = member) =>
  create(browser, '/api/v1/me/tokens', personal(extra));
const newSession = (extra: object = {}) => ({ projectId: api.acme.projectId, harness: 'fake', ...extra });
const userIdOf = async (email: string) =>
  (await api.db.owner.selectFrom('users').select('id').where('email', '=', email).executeTakeFirstOrThrow())
    .id;

describe('making tokens', () => {
  it('shows a token once and stores only its hash', async () => {
    const created = await serviceToken();
    expect(created.token).toMatch(new RegExp(`^${created.prefix}_`));
    const listed = await admin.get<{ items: ApiTokenView[] }>(`${ORG}/tokens`);
    expect(ApiTokenView.strict().parse(listed.body.items.find(({ id }) => id === created.id))).toMatchObject({
      kind: 'service',
      role: 'member',
      status: 'active',
      lastUsedAt: null,
    });
    expect(JSON.stringify(listed.body)).not.toContain(created.token);
    const secret = created.token.slice(created.prefix.length + 1);
    const rows = await api.db.owner.selectFrom('api_tokens').selectAll().execute();
    expect(JSON.stringify(rows)).not.toContain(secret);
    expect(JSON.stringify(await api.audit())).not.toContain(secret);
    expect(api.logs.join('')).not.toContain(secret);
  });

  it('lets admins make service tokens, and members their own', async () => {
    expect((await member.post(`${ORG}/tokens`, service())).status).toBe(403);
    expect((await member.get(`${ORG}/tokens`)).status).toBe(403);
    expect((await viewer.post('/api/v1/me/tokens', personal())).status).toBe(403);
    const own = await personalToken();
    const theirs = await member.get<{ items: ApiTokenView[] }>('/api/v1/me/tokens');
    expect(theirs.body.items.map(({ id }) => id)).toContain(own.id);
    const others = await admin.get<{ items: ApiTokenView[] }>('/api/v1/me/tokens');
    expect(others.body.items.map(({ id }) => id)).not.toContain(own.id);
    expect((await admin.call('DELETE', `/api/v1/me/tokens/${own.id}`)).status).toBe(404);
    // An admin can revoke it, and see it among the organization's.
    expect((await admin.call<ApiTokenView>('DELETE', `${ORG}/tokens/${own.id}`)).body.status).toBe('revoked');
  });

  it('refuses scopes that the role or the project does not allow', async () => {
    expect((await admin.post(`${ORG}/tokens`, service({ scopes: ['audit.read'] }))).status).toBe(400);
    expect((await admin.post(`${ORG}/tokens`, service({ scopes: ['token.manage'] }))).status).toBe(400);
    expect((await admin.post(`${ORG}/tokens`, service({ role: 'owner' }))).status).toBe(400);
    const whole = service({ role: 'admin', projectId: api.acme.projectId, scopes: ['audit.read'] });
    expect((await admin.post(`${ORG}/tokens`, whole)).status).toBe(400);
    const elsewhere = service({ projectId: api.globex.projectId });
    expect((await admin.post(`${ORG}/tokens`, elsewhere)).status).toBe(404);
    const foreign = personal({ organizationId: api.globex.organizationId });
    expect((await member.post('/api/v1/me/tokens', foreign)).status).toBe(404);
  });

  it('follows the settings about tokens', async () => {
    const set = (key: string, change: object) =>
      admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes: [{ key, ...change }] });
    const token = await personalToken();
    const program = api.program(token.token);
    try {
      expect((await set('api.maxTokenLifetimeDays', { value: 7 })).status).toBe(200);
      const long = await member.post('/api/v1/me/tokens', personal({ expiresInDays: 8 }));
      expect(long.body.error.code).toBe('not_allowed_by_policy');
      await personalToken({ expiresInDays: 7 });
      expect((await set('api.tokensEnabled', { value: false })).status).toBe(200);
      expect((await member.post('/api/v1/me/tokens', personal({ expiresInDays: 1 }))).status).toBe(422);
      expect((await program.get(`${ORG}/sessions`)).status).toBe(401);
    } finally {
      await set('api.tokensEnabled', { clear: true });
      await set('api.maxTokenLifetimeDays', { clear: true });
    }
    expect((await program.get(`${ORG}/sessions`)).status).toBe(200);
  });
});

describe('using a token', () => {
  it('works without cookie and CSRF token, and is itself in the audit log', async () => {
    const token = await serviceToken();
    const program = api.program(token.token);
    const session = await api.createSession(program, { firstMessage: 'hello' });
    const { user, organizations, csrfToken, platformAdmin } = (await program.get<Me>('/api/v1/me')).body;
    expect(session.ownerUserId).toBe(user.id);
    expect(organizations.map(({ slug }) => slug)).toEqual(['acme']);
    expect({ csrfToken, platformAdmin }).toEqual({ csrfToken: '', platformAdmin: false });

    const entry = await api.db.owner
      .selectFrom('audit_log')
      .selectAll()
      .where('action', '=', 'session.create')
      .where('target_id', '=', session.id)
      .executeTakeFirstOrThrow();
    expect(entry).toMatchObject({ actor_kind: 'api_token', actor_user_id: user.id });
    expect(entry.detail).toMatchObject({ tokenId: token.id });
    const turn = await api.db.owner
      .selectFrom('turns')
      .select('trigger')
      .where('session_id', '=', session.id)
      .executeTakeFirstOrThrow();
    expect(turn.trigger).toBe('api');
    // Its identity is no person of the organization.
    const members = await admin.get<{ items: { user: { id: string } }[] }>(`${ORG}/members`);
    expect(JSON.stringify(members.body)).not.toContain(user.id);
    const listed = await admin.get<{ items: ApiTokenView[] }>(`${ORG}/tokens`);
    expect(listed.body.items.find(({ id }) => id === token.id)?.lastUsedAt).not.toBeNull();
  });

  it('does only what its scopes say', async () => {
    const reader = api.program((await serviceToken({ scopes: ['project.read'] })).token);
    expect((await reader.get(`${ORG}/projects`)).status).toBe(200);
    const refusals: [string, string, object?][] = [
      ['GET', `${ORG}/sessions`],
      ['POST', `${ORG}/sessions`, newSession()],
      ['GET', `${ORG}/audit`],
      ['GET', `${ORG}/usage`],
      ['GET', `${ORG}/webhooks`],
      ['POST', `${ORG}/subscriptions`, {}],
      ['GET', `${ORG}/tokens`],
      ['POST', `${ORG}/tokens`, service()],
      ['GET', '/api/v1/me/tokens'],
      ['POST', '/api/v1/me/tokens', personal()],
      ['GET', '/api/v1/platform/settings'],
    ];
    for (const [method, path, body] of refusals) {
      const { status } = await reader.call(method, path, body, { 'idempotency-key': crypto.randomUUID() });
      expect(status, `${method} ${path}`).toBe(403);
    }
    // Naming an account or a connector needs its own scope.
    const starter = api.program((await serviceToken({ scopes: ['session.create'] })).token);
    const withAccount = newSession({ harnessAccountId: crypto.randomUUID() });
    expect((await starter.post(`${ORG}/sessions`, withAccount)).status).toBe(403);
    const withConnector = newSession({ connectorIds: [crypto.randomUUID()] });
    expect((await starter.post(`${ORG}/sessions`, withConnector)).status).toBe(403);
  });

  it('may write to its sessions without being allowed to read them', async () => {
    const writer = api.program((await serviceToken({ scopes: ['session.create', 'session.message'] })).token);
    const session = await api.createSession(writer);
    await api.post(writer, session.id, 'hello');
    expect((await writer.get(`${ORG}/sessions/${session.id}`)).status).toBe(404);
    const other = await api.createSession(member);
    expect((await writer.post(`${ORG}/sessions/${other.id}/messages`, { body: 'x' })).status).toBe(404);
  });

  it('knows no other organization, even one its user belongs to', async () => {
    const program = api.program(
      (await personalToken({ scopes: ['org.read', 'project.read', ...SESSION_SCOPES] }, admin)).token,
    );
    expect((await admin.get('/api/v1/orgs/globex/projects')).status).toBe(200);
    for (const path of ['projects', 'sessions', `projects/${api.globex.projectId}`]) {
      expect((await program.get(`/api/v1/orgs/globex/${path}`)).status, path).toBe(404);
    }
    const { items } = (await program.get<{ items: Organization[] }>('/api/v1/orgs')).body;
    expect(items.map(({ slug }) => slug)).toEqual(['acme']);
  });

  it('stays in its project', async () => {
    const other = await admin.post<Project>(`${ORG}/projects`, { slug: 'other', name: 'Other' });
    const inside = await personalToken({
      projectId: api.acme.projectId,
      scopes: ['project.read', ...SESSION_SCOPES],
    });
    const program = api.program(inside.token);
    const elsewhere = await api.createSession(member, { projectId: other.body.id });
    const here = await api.createSession(program);
    const { items } = (await program.get<{ items: Project[] }>(`${ORG}/projects`)).body;
    expect(items.map(({ id }) => id)).toEqual([api.acme.projectId]);
    expect((await program.get(`${ORG}/projects/${other.body.id}`)).status).toBe(404);
    expect((await program.post(`${ORG}/sessions`, newSession({ projectId: other.body.id }))).status).toBe(
      404,
    );
    expect((await program.get(`${ORG}/sessions/${elsewhere.id}`)).status).toBe(404);
    expect((await program.post(`${ORG}/sessions/${elsewhere.id}/end`)).status).toBe(404);
    const sessions = await program.get<{ items: Session[] }>(`${ORG}/sessions?limit=100`);
    expect(sessions.body.items.map(({ id }) => id)).toContain(here.id);
    expect(new Set(sessions.body.items.map(({ projectId }) => projectId))).toEqual(
      new Set([api.acme.projectId]),
    );
  });

  it('answers 401 to a token that is unknown, malformed, expired or revoked', async () => {
    const token = await serviceToken({ expiresInDays: 1 });
    const revoked = await serviceToken();
    await admin.call('DELETE', `${ORG}/tokens/${revoked.id}`);
    const wrong = `${token.token.slice(0, -4)}AAAA`;
    for (const value of [wrong, 'yk_x_y', 'nonsense', revoked.token]) {
      const answer = await api.program(value).get(`${ORG}/sessions`);
      expect(answer.status, value.slice(0, 5)).toBe(401);
    }
    // A cookie does not help a request with a bad token.
    const both = await admin.call('GET', `${ORG}/sessions`, undefined, { authorization: 'Bearer nonsense' });
    expect(both.status).toBe(401);
    expect((await api.program(token.token).get(`${ORG}/sessions`)).status).toBe(200);
    await api.db.owner
      .updateTable('api_tokens')
      .set({ expires_at: api.clock.now() })
      .where('id', '=', token.id)
      .execute();
    expect((await api.program(token.token).get(`${ORG}/sessions`)).status).toBe(401);
  });

  it('loses a right with its user at once, and stops with the membership', async () => {
    const token = await personalToken();
    const program = api.program(token.token);
    const userId = await userIdOf('member@example.test');
    const setRole = (role: 'viewer' | 'member') =>
      api.db.owner.updateTable('memberships').set({ role }).where('user_id', '=', userId).execute();
    expect((await program.post(`${ORG}/sessions`, newSession())).status).toBe(201);
    await setRole('viewer');
    expect((await program.post(`${ORG}/sessions`, newSession())).status).toBe(403);
    await setRole('member');
    expect((await program.post(`${ORG}/sessions`, newSession())).status).toBe(201);

    const other = await api.browser('member2@example.test');
    const theirs = await personalToken({}, other);
    const theirId = await userIdOf('member2@example.test');
    expect((await admin.call('DELETE', `${ORG}/members/${theirId}`)).status).toBeLessThan(300);
    expect((await api.program(theirs.token).get(`${ORG}/sessions`)).status).toBe(401);
  });

  it('ends its sessions when a service token is revoked', async () => {
    const token = await serviceToken();
    const session = await api.createSession(api.program(token.token), { firstMessage: 'hello' });
    await admin.call('DELETE', `${ORG}/tokens/${token.id}`);
    expect((await admin.get<Session>(`${ORG}/sessions/${session.id}`)).body.status).toBe('archived');
    // Again changes nothing.
    expect((await admin.call('DELETE', `${ORG}/tokens/${token.id}`)).status).toBe(200);
    const revoked = (await api.audit()).filter(
      ({ action, detail }) => action === 'token.revoke' && detail['sessionsEnded'] === 1,
    );
    expect(revoked).toHaveLength(1);
  });

  it('keeps the idempotency keys of tokens apart', async () => {
    const [one, two] = [
      api.program((await personalToken()).token),
      api.program((await personalToken()).token),
    ];
    const make = (program: TestBrowser) => program.post<Session>(`${ORG}/sessions`, newSession(), 'same-key');
    const [first, again, other] = [await make(one), await make(one), await make(two)];
    expect(again.body.id).toBe(first.body.id);
    expect(other.body.id).not.toBe(first.body.id);
  });

  it('streams events, until the token is revoked', async () => {
    const token = await serviceToken();
    const program = api.program(token.token);
    const session = await api.createSession(program);
    const source = await TestEventSource.open(program, session.id);
    await api.post(program, session.id, 'hello');
    await source.waitFor('message.created');
    await admin.call('DELETE', `${ORG}/tokens/${token.id}`);
    // The end of the session makes the stream look again.
    await until(() => source.ended, 'the stream to end');
    expect(source.types).not.toContain('session.updated');
  });
});

describe('rate limits', () => {
  it('answers 429 with the time to wait, for each token by itself', async () => {
    const [one, two] = [
      api.program((await personalToken()).token),
      api.program((await personalToken()).token),
    ];
    const answers = await Promise.all(
      Array.from({ length: PER_TOKEN + 5 }, () => one.fetch('GET', `${ORG}/sessions`)),
    );
    const refused = answers.filter(({ status }) => status === 429);
    expect(refused).toHaveLength(5);
    expect(Number(refused[0]?.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await two.get(`${ORG}/sessions`)).status).toBe(200);
    expect((await member.get(`${ORG}/sessions`)).status).toBe(200);
    api.clock.advance(60 / PER_TOKEN + 1);
    expect((await one.get(`${ORG}/sessions`)).status).toBe(200);
  });

  it('limits all tokens of an organization together', async () => {
    await api.db.owner.deleteFrom('rate_limits').execute();
    const token = await personalToken();
    expect((await api.program(token.token).get(`${ORG}/sessions`)).status).toBe(200);
    await api.db.owner.updateTable('rate_limits').set({ tokens: 0 }).where('bucket', '=', 'tokens').execute();
    const answer = await api.program(token.token).get(`${ORG}/sessions`);
    expect(answer.status).toBe(429);
    expect(answer.body.error.code).toBe('rate_limited');
  });
});

it('writes an audit entry for each change', async () => {
  const actions = (await api.audit()).map(({ action }: Pick<AuditEntry, 'action'>) => action);
  expect(actions).toEqual(expect.arrayContaining(['token.create', 'token.revoke']));
});
