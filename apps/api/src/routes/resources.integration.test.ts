import {
  type AuditEntry,
  SessionDefaults,
  type Message,
  type PostMessageAccepted,
  type Project,
  ProviderProfileView,
  Session,
  SessionListItem,
  type TurnView,
} from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';
import { bootMachine } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let viewer: TestBrowser;
beforeAll(async () => {
  api = await startTestApi();
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
  viewer = await api.browser('viewer@example.test');
});
afterAll(() => api.close());

const newSession = (extra: object = {}) => ({ projectId: api.acme.projectId, harness: 'fake', ...extra });
const count = async (table: 'sessions' | 'messages' | 'turns' | 'jobs' | 'events', sessionId?: string) => {
  let query = api.db.owner.selectFrom(table).select((eb) => eb.fn.countAll<string>().as('n'));
  if (sessionId !== undefined && table !== 'sessions' && table !== 'jobs') {
    query = query.where('session_id', '=', sessionId);
  }
  return Number((await query.executeTakeFirstOrThrow()).n);
};

describe('organizations and permissions', () => {
  it('hides an organization from those who do not belong to it', async () => {
    for (const path of ['sessions', 'projects', 'audit', `sessions/${crypto.randomUUID()}`]) {
      const answer = await member.get(`/api/v1/orgs/globex/${path}`);
      expect(answer.status).toBe(404);
      expect(answer.body).toEqual((await member.get(`/api/v1/orgs/no-such-org/${path}`)).body);
    }
  });

  it('never finds a resource of another organization by its ID', async () => {
    const session = await api.createSession(admin);
    expect((await admin.get(`/api/v1/orgs/globex/sessions/${session.id}`)).status).toBe(404);
    expect((await admin.get(`/api/v1/orgs/globex/projects/${api.acme.projectId}`)).status).toBe(404);
  });

  it('lets a viewer look but not act', async () => {
    const session = await api.createSession(member);
    const id = crypto.randomUUID();
    const attempts: [string, object?][] = [
      [`${ORG}/sessions`, newSession()],
      [`${ORG}/sessions/${session.id}/messages`, { body: 'hi' }],
      [`${ORG}/sessions/${session.id}/approvals/${id}`, { decision: 'allow' }],
      [`${ORG}/sessions/${session.id}/turns/${id}/interrupt`],
      [`${ORG}/sessions/${session.id}/end`],
      [`${ORG}/projects`, { slug: 'nope', name: 'Nope' }],
    ];
    for (const [path, body] of attempts) {
      const answer = await viewer.post(path, body);
      expect(answer.status, path).toBe(403);
      expect(answer.body.error.code, path).toBe('forbidden');
    }
    for (const who of [viewer, member]) expect((await who.get(`${ORG}/audit`)).status).toBe(403);
    expect((await admin.get<Page<AuditEntry>>(`${ORG}/audit`)).body.items.length).toBeGreaterThan(0);
    expect((await viewer.get(`${ORG}/sessions/${session.id}`)).status).toBe(404);
    expect((await viewer.get(`${ORG}/projects`)).status).toBe(200);
    const denials = (await api.audit()).filter(({ action }) => action === 'permission.denied');
    expect(denials.map(({ detail }) => detail['permission'])).toEqual(
      expect.arrayContaining(['session.create', 'session.message', 'approval.answer', 'audit.read']),
    );
    expect(denials.every(({ outcome }) => outcome === 'denied')).toBe(true);
  });

  it('keeps sessions private to their owner, except that an admin may read them', async () => {
    const own = await api.createSession(member, { title: 'Private' });
    const others = await api.createSession(admin);
    expect((await member.get(`${ORG}/sessions/${others.id}`)).status).toBe(404);
    expect((await member.get(`${ORG}/sessions/${others.id}/messages`)).status).toBe(404);
    expect((await member.get(`${ORG}/sessions?owner=all`)).status).toBe(403);

    expect((await admin.get<Session>(`${ORG}/sessions/${own.id}`)).body.title).toBe('Private');
    const refused = await admin.post(`${ORG}/sessions/${own.id}/messages`, { body: 'hi' });
    expect(refused.status).toBe(403);
    expect((await admin.call('PATCH', `${ORG}/sessions/${own.id}`, { title: 'Mine' })).status).toBe(403);

    const mine = await member.get<Page<Session>>(`${ORG}/sessions?limit=100`);
    expect(new Set(mine.body.items.map((s) => s.ownerUserId)).size).toBe(1);
    const all = await admin.get<Page<Session>>(`${ORG}/sessions?owner=all&limit=100`);
    expect(all.body.items.map(({ id }) => id)).toEqual(expect.arrayContaining([own.id, others.id]));
  });

  it('applies a changed role to the next request of the same web session', async () => {
    const { id: userId } = await api.db.owner
      .selectFrom('users')
      .select('id')
      .where('email', '=', 'member@example.test')
      .executeTakeFirstOrThrow();
    const setRole = (role: 'member' | 'viewer') =>
      api.db.owner.updateTable('memberships').set({ role }).where('user_id', '=', userId).execute();
    await setRole('viewer');
    expect((await member.post(`${ORG}/sessions`, newSession())).status).toBe(403);
    await setRole('member');
    expect((await member.post(`${ORG}/sessions`, newSession())).status).toBe(201);
  });
});

describe('projects and provider profiles', () => {
  it('lets an admin create a project once', async () => {
    const created = await admin.post<Project>(`${ORG}/projects`, { slug: 'web', name: 'Web' });
    expect(created.status).toBe(201);
    expect((await admin.get<Project>(`${ORG}/projects/${created.body.id}`)).body).toEqual(created.body);
    expect((await admin.post(`${ORG}/projects`, { slug: 'web', name: 'Again' })).body.error.code).toBe(
      'conflict',
    );
    expect((await member.post(`${ORG}/projects`, { slug: 'x', name: 'X' })).status).toBe(403);
    const list = await member.get<Page<Project>>(`${ORG}/projects`);
    expect(list.body.items.map(({ slug }) => slug)).toEqual(['default', 'web']);
  });

  it('lists provider profiles without their configuration', async () => {
    const { body } = await member.get<Page<unknown>>(`${ORG}/provider-profiles`);
    expect(body.items).toHaveLength(1);
    expect(ProviderProfileView.strict().parse(body.items[0])).toMatchObject({ kind: 'local', name: 'local' });
  });
});

describe('sessions', () => {
  it('creates a session with the platform settings, its first message and a job', async () => {
    const session = Session.parse(await api.createSession(member, { firstMessage: 'Fix the test\nplease' }));
    expect(session).toMatchObject({
      title: 'Fix the test',
      status: 'open',
      machine: null,
      effective: {
        idleTimeoutSeconds: 900,
        maxLifetimeSeconds: 604_800,
        sources: { 'vm.idle_timeout': 'platform' },
      },
    });
    const messages = await member.get<Page<Message>>(`${ORG}/sessions/${session.id}/messages`);
    expect(messages.body.items).toMatchObject([{ seq: 1, role: 'user', body: 'Fix the test\nplease' }]);
    const jobs = await api.db.owner.selectFrom('jobs').select(['kind', 'payload']).execute();
    expect(jobs).toContainEqual({
      kind: 'turn.dispatch',
      payload: {
        sessionId: session.id,
        turnId: messages.body.items[0]?.turnId,
        // Of the request, for the logs.
        requestId: expect.any(String) as string,
      },
    });
  });

  it('refuses what cannot run', async () => {
    const codeOf = async (input: object) => (await member.post(`${ORG}/sessions`, input)).body.error.code;
    expect(await codeOf(newSession({ harness: 'codex' }))).toBe('harness_not_enabled');
    expect(await codeOf(newSession({ projectId: crypto.randomUUID() }))).toBe('not_found');
    expect(await codeOf(newSession({ projectId: api.globex.projectId }))).toBe('not_found');
    expect(await codeOf(newSession({ providerProfileId: api.globex.profileId }))).toBe('not_found');
    const invalid = await member.post(`${ORG}/sessions`, { harness: 'nope' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toMatchObject({
      code: 'validation_failed',
      details: { fields: [{ path: 'projectId' }, { path: 'harness' }] },
    });
  });

  it('refuses the local provider outside development', async () => {
    const production = await startTestApi({
      env: { YOKE_ENV: 'production', YOKE_ENABLED_HARNESSES: 'fake' },
    });
    try {
      const browser = await production.browser('member@example.test');
      const answer = await browser.post(`${ORG}/sessions`, {
        projectId: production.acme.projectId,
        harness: 'fake',
      });
      expect(answer.body.error.code).toBe('provider_incompatible');
    } finally {
      await production.close();
    }
  });

  it('pages through sessions and messages', async () => {
    const session = await api.createSession(admin);
    for (const body of ['one', 'two', 'three']) {
      api.clock.advance(1);
      await api.post(admin, session.id, body);
    }
    const path = `${ORG}/sessions/${session.id}/messages?limit=2`;
    const first = await admin.get<Page<Message>>(path);
    expect(first.body.items.map(({ body }) => body)).toEqual(['one', 'two']);
    const second = await admin.get<Page<Message>>(`${path}&cursor=${first.body.nextCursor ?? ''}`);
    expect(second.body).toMatchObject({ items: [{ body: 'three' }], nextCursor: null });

    const newest = await admin.get<Page<Session>>(`${ORG}/sessions?limit=1`);
    expect(newest.body.items[0]?.id).toBe(session.id);
    const older = await admin.get<Page<Session>>(
      `${ORG}/sessions?limit=1&cursor=${encodeURIComponent(newest.body.nextCursor ?? '')}`,
    );
    expect(older.body.items[0]?.id).not.toBe(session.id);
    expect((await admin.get(`${ORG}/sessions?cursor=nonsense`)).body.error.code).toBe('validation_failed');
  });

  it('refuses messages while archived and accepts them once reopened', async () => {
    const session = await api.createSession(member);
    const path = `${ORG}/sessions/${session.id}`;
    const archived = await member.call<Session>('PATCH', path, { status: 'archived', title: 'Done' });
    expect(archived.body).toMatchObject({ status: 'archived', title: 'Done' });
    expect((await member.post(`${path}/messages`, { body: 'hi' })).body.error.code).toBe('session_closed');
    await member.call('PATCH', path, { status: 'open' });
    expect((await member.post(`${path}/messages`, { body: 'hi' })).status).toBe(202);
  });

  it('ends a session by asking for its machine to be destroyed and dropping queued turns', async () => {
    const session = await api.createSession(member, { firstMessage: 'hello' });
    const { machine } = await bootMachine(api, session.id);
    const path = `${ORG}/sessions/${session.id}/end`;
    // Clients may name a content type although there is no body.
    const ended = await member.call<Session>('POST', path, undefined, { 'content-type': 'application/json' });
    expect(ended.status).toBe(202);
    expect(ended.body.status).toBe('archived');
    await member.post(path);
    const jobs = await api.db.owner
      .selectFrom('jobs')
      .select(['key', 'payload'])
      .where('kind', '=', 'vm.destroy')
      .execute();
    expect(jobs).toEqual([{ key: machine.id, payload: { machineId: machine.id, reason: 'user_ended' } }]);
    const turns = await api.db.owner
      .selectFrom('turns')
      .select('status')
      .where('session_id', '=', session.id)
      .execute();
    expect(turns).toEqual([{ status: 'cancelled' }]);
    const events = await api.db.owner
      .selectFrom('events')
      .select(['type', 'payload'])
      .where('session_id', '=', session.id)
      .orderBy('seq')
      .execute();
    expect(events.map(({ type }) => type)).toEqual([
      'message.created',
      'turn.interrupted',
      'session.updated',
    ]);
    expect(events[1]?.payload).toMatchObject({ reason: 'user_ended' });

    const messages = `${ORG}/sessions/${session.id}/messages`;
    expect((await member.post(messages, { body: 'hi' })).body.error.code).toBe('session_closed');
    await member.call('PATCH', `${ORG}/sessions/${session.id}`, { status: 'open' });
    expect((await member.post(messages, { body: 'hi' })).status).toBe(202);
  });

  it('cancels a queued turn at once, and refuses to interrupt an ended one', async () => {
    const session = await api.createSession(member);
    const { turnId } = await api.post(member, session.id, 'hello');
    const path = `${ORG}/sessions/${session.id}/turns/${turnId}/interrupt`;
    expect((await member.post<TurnView>(path)).body).toMatchObject({ id: turnId, status: 'cancelled' });
    expect((await member.post(path)).body.error.code).toBe('turn_not_running');
  });
});

describe('idempotency', () => {
  it('creates one session for concurrent requests with one key', async () => {
    const before = await count('sessions');
    const body = newSession({ firstMessage: 'once' });
    const answers = await Promise.all(
      [1, 2, 3].map(() => member.post<Session>(`${ORG}/sessions`, body, 'create-1')),
    );
    expect(answers.map(({ status }) => status)).toEqual([201, 201, 201]);
    expect(new Set(answers.map((a) => a.body.id)).size).toBe(1);
    expect(await count('sessions')).toBe(before + 1);
    const id = answers[0]?.body.id ?? '';
    expect([await count('messages', id), await count('turns', id)]).toEqual([1, 1]);

    expect((await member.post<Session>(`${ORG}/sessions`, body, 'create-1')).body.id).toBe(id);
    const reused = await member.post(`${ORG}/sessions`, { ...body, title: 'Another one' }, 'create-1');
    expect([reused.status, reused.body.error.code]).toEqual([409, 'idempotency_key_reused']);
  });

  it('stores one message, turn and job for concurrent requests with one key', async () => {
    const session = await api.createSession(member);
    const jobs = await count('jobs');
    const path = `${ORG}/sessions/${session.id}/messages`;
    const answers = await Promise.all(
      [1, 2].map(() => member.post<PostMessageAccepted>(path, { body: 'once' }, 'post-1')),
    );
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]?.status).toBe(202);
    expect([await count('messages', session.id), await count('turns', session.id)]).toEqual([1, 1]);
    expect(await count('events', session.id)).toBe(1);
    expect(await count('jobs')).toBe(jobs + 1);

    const reused = await member.post(path, { body: 'different' }, 'post-1');
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('idempotency_key_reused');
  });

  it('requires a key', async () => {
    const session = await api.createSession(member);
    for (const [path, body] of [
      [`${ORG}/sessions`, newSession()],
      [`${ORG}/sessions/${session.id}/messages`, { body: 'hi' }],
    ] as const) {
      const answer = await member.call('POST', path, body);
      expect(answer.status).toBe(400);
      expect(answer.body.error.code).toBe('idempotency_key_required');
    }
  });
});

describe('names of people', () => {
  it('come with a list of sessions, for members of the same organization only', async () => {
    const own = await api.createSession(member);
    const list = await admin.get<Page<SessionListItem>>(`${ORG}/sessions?owner=all&limit=100`);
    for (const item of list.body.items) expect(SessionListItem.strict().parse(item)).toEqual(item);
    const ownerOf = (items: SessionListItem[]) => items.find(({ id }) => id === own.id)?.owner;
    expect(ownerOf(list.body.items)).toEqual({
      id: own.ownerUserId,
      displayName: 'member',
      email: 'member@example.test',
    });
    const mine = await member.get<Page<SessionListItem>>(`${ORG}/sessions?limit=100`);
    expect(ownerOf(mine.body.items)?.email).toBe('member@example.test');

    const membership = await api.db.owner
      .deleteFrom('memberships')
      .where('user_id', '=', own.ownerUserId)
      .returningAll()
      .executeTakeFirstOrThrow();
    try {
      const after = await admin.get<Page<SessionListItem>>(`${ORG}/sessions?owner=all&limit=100`);
      expect(ownerOf(after.body.items)).toBeNull();
      const audit = await admin.get<Page<AuditEntry>>(`${ORG}/audit?limit=100`);
      const byMember = audit.body.items.filter(({ actorUserId }) => actorUserId === own.ownerUserId);
      expect(byMember.length).toBeGreaterThan(0);
      expect(byMember.every(({ actor }) => actor === null)).toBe(true);
    } finally {
      await api.db.owner.insertInto('memberships').values(membership).execute();
    }
  });

  it('come with the audit log', async () => {
    await api.createSession(member);
    const { body } = await admin.get<Page<AuditEntry>>(`${ORG}/audit?limit=1`);
    expect(body.items[0]).toMatchObject({
      action: 'session.create',
      actor: { displayName: 'member', email: 'member@example.test' },
    });
  });
});

it('names the provider of a session, wherever a session is shown', async () => {
  const created = await api.createSession(member);
  expect(created.provider).toMatchObject({ kind: 'local', name: 'local' });
  const list = await member.get<Page<SessionListItem>>(`${ORG}/sessions?limit=100`);
  const shown = await member.get<Session>(`${ORG}/sessions/${created.id}`);
  const renamed = await member.call<Session>('PATCH', `${ORG}/sessions/${created.id}`, { title: 'New' });
  for (const session of [list.body.items.find(({ id }) => id === created.id), shown.body, renamed.body]) {
    expect(session?.provider).toEqual(created.provider);
  }
});

it('tells the limits of a new session before it is created', async () => {
  const defaults = await viewer.get<SessionDefaults>(`${ORG}/session-defaults`);
  expect(defaults.status).toBe(200);
  expect(SessionDefaults.strict().parse(defaults.body)).toEqual(defaults.body);
  const { provider, ...limits } = defaults.body;
  const created = await api.createSession(member);
  expect(created.effective).toEqual(limits);
  expect(provider).toEqual({ allowedProfileIds: [], defaultProfileIds: { fake: created.provider?.id } });
  expect((await member.get('/api/v1/orgs/globex/session-defaults')).status).toBe(404);
});

describe('audit', () => {
  it('shows admins what happened, page by page', async () => {
    const seen: AuditEntry[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const query: string = cursor === '' ? '' : `&cursor=${cursor}`;
      const { body }: { body: Page<AuditEntry> } = await admin.get<Page<AuditEntry>>(
        `${ORG}/audit?limit=5${query}`,
      );
      seen.push(...body.items);
      cursor = body.nextCursor;
    }
    expect(new Set(seen.map(({ id }) => id)).size).toBe(seen.length);
    expect(seen.map(({ action }) => action)).toEqual(
      expect.arrayContaining([
        'project.create',
        'session.create',
        'session.archive',
        'session.reopen',
        'session.end',
        'turn.interrupt',
        'permission.denied',
      ]),
    );
  });
});

it('answers unknown routes and broken bodies with the envelope', async () => {
  expect((await member.get('/nowhere')).body.error.code).toBe('not_found');
  const broken = await member.fetch('POST', `${ORG}/projects`, undefined, {
    'content-type': 'application/json',
  });
  expect(broken.status).toBe(403);
  const response = await fetch(`${api.url}${ORG}/projects`, {
    method: 'POST',
    headers: { cookie: admin.cookie, 'content-type': 'application/json' },
    body: '{',
  });
  expect(response.status).toBe(403);
  expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
});
