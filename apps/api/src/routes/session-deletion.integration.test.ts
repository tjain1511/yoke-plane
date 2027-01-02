import { randomUUID } from 'node:crypto';
import type { CreatedApiToken, Session, SessionDeletions, SessionsDeleting } from '@yoke/contracts';
import { dumpOrganization, resetSessions } from '@yoke/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { TestEventSource } from '../testing/event-source.ts';
import { bootMachine, mintToken, RawRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let viewer: TestBrowser;
beforeAll(async () => {
  api = await startTestApi();
  [admin, member, viewer] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
    api.browser('viewer@example.test'),
  ]);
});
afterAll(() => api.close());
beforeEach(() => resetSessions(api.db.owner));

const pathOf = ({ id }: Pick<Session, 'id'>) => `${ORG}/sessions/${id}`;
const remove = <T = SessionsDeleting>(browser: TestBrowser, session: Pick<Session, 'id'>) =>
  browser.call<T>('DELETE', pathOf(session));
const removeAll = <T = SessionsDeleting>(browser: TestBrowser, sessionIds: string[]) =>
  browser.call<T>('POST', `${ORG}/sessions/delete`, { sessionIds });
const said = ({ status, body }: { status: number; body: unknown }) =>
  `${String(status)} ${(body as { error?: { code: string } }).error?.code ?? 'ok'}`;
const jobs = () =>
  api.db.owner.selectFrom('jobs').select(['key', 'payload']).where('kind', '=', 'session.delete').execute();
const stored = async ({ id }: Pick<Session, 'id'>) =>
  (await api.db.owner.selectFrom('sessions').select('status').where('id', '=', id).executeTakeFirstOrThrow())
    .status;
const listed = async (browser: TestBrowser, query = '') =>
  (await browser.get<{ items: Session[] }>(`${ORG}/sessions?${query}`)).body.items.map(({ id }) => id);
const audited = async (action: string) => (await api.audit()).filter((entry) => entry.action === action);

describe('deleting one session', () => {
  it('takes it away from everybody at once, and asks the worker once', async () => {
    const session = await api.createSession(member, { firstMessage: 'hello' });
    const other = await api.createSession(member);
    const answer = await remove(member, session);
    expect(answer).toMatchObject({ status: 202, body: { deleting: [session.id], refused: [] } });

    for (const query of ['', 'status=open', 'status=archived', 'owner=all']) {
      expect(await listed(admin, query)).not.toContain(session.id);
    }
    expect(await listed(member)).toEqual([other.id]);
    const refusals = await Promise.all([
      member.get(pathOf(session)),
      member.get(`${pathOf(session)}/messages`),
      member.get(`${pathOf(session)}/events`),
      member.post(`${pathOf(session)}/messages`, { body: 'again' }),
      member.call('PATCH', pathOf(session), { title: 'x' }),
      member.call('PATCH', pathOf(session), { status: 'open' }),
      member.call('POST', `${pathOf(session)}/end`),
      member.post(`${pathOf(session)}/machine/wake`, { startNew: true }),
    ]);
    expect(refusals.map(said)).toEqual(refusals.map(() => '404 not_found'));

    expect(said(await remove(member, session))).toBe('202 ok');
    expect(await jobs()).toEqual([{ key: session.id, payload: { sessionId: session.id } }]);
    expect(await audited('session.delete')).toMatchObject([
      { outcome: 'ok', detail: { projectId: api.acme.projectId } },
    ]);
  });

  it('works for one that was ended', async () => {
    const session = await api.createSession(member);
    expect((await member.call('POST', `${pathOf(session)}/end`)).status).toBe(202);
    expect(said(await remove(member, session))).toBe('202 ok');
    expect(await stored(session)).toBe('deleting');
  });

  it('is for its owner and for admins', async () => {
    const mine = await api.createSession(member);
    const admins = await api.createSession(admin);
    expect(said(await remove(viewer, mine))).toBe('404 not_found');
    expect(said(await remove(member, admins))).toBe('404 not_found');
    expect(said(await remove(member, { id: randomUUID() }))).toBe('404 not_found');
    expect(await audited('permission.denied')).toMatchObject([
      { outcome: 'denied', detail: { permission: 'session.delete_all' } },
      { outcome: 'denied', detail: { permission: 'session.delete_all' } },
    ]);
    expect([await stored(mine), await stored(admins)]).toEqual(['open', 'open']);
    expect(said(await remove(admin, mine))).toBe('202 ok');
  });

  it('needs scopes of its own from a token', async () => {
    const program = async (scopes: string[]) => {
      const body = { name: 'CI', role: 'admin', scopes };
      const { status, body: token } = await admin.post<CreatedApiToken>(`${ORG}/tokens`, body);
      expect(status).toBe(201);
      return api.program(token.token);
    };
    const session = await api.createSession(member);
    const reader = await program(['session.read_all', 'session.read_own', 'session.end']);
    expect(said(await remove(reader, session))).toBe('403 forbidden');
    expect(said(await removeAll(reader, [session.id]))).toBe('403 forbidden');
    const own = await program(['session.read_all', 'session.delete']);
    expect(said(await remove(own, session))).toBe('403 forbidden');
    const all = await program(['session.delete_all']);
    expect(said(await remove(all, session))).toBe('202 ok');
  });

  it('ends open streams, and its runtime is sent away', async () => {
    const session = await api.createSession(member);
    const { machine } = await bootMachine(api, session.id);
    const runtime = await RawRuntime.connect(api, await mintToken(api, machine));
    await runtime.next('welcome');
    const { turnId } = await api.post(member, session.id, 'hello');
    await runtime.next('turn.start');
    const stream = await TestEventSource.open(member, session.id);
    await stream.waitFor('snapshot');
    expect(said(await remove(member, session))).toBe('202 ok');
    await until(() => stream.ended, 'the stream to end');
    runtime.event(turnId, 1, { type: 'message.delta', text: 'late' });
    await until(() => runtime.closeCode, 'the connection to close');
  });
});

describe('deleting several sessions', () => {
  it('deletes what the caller may delete, and says what became of the rest', async () => {
    const mine = [await api.createSession(member), await api.createSession(member)];
    const foreign = await api.createSession(admin);
    const missing = randomUUID();
    const ids = [...mine.map(({ id }) => id), foreign.id, missing];
    const before = await dumpOrganization(api.db.owner, api.globex.organizationId);
    // Named twice, and asked for twice at the same time.
    const answers = await Promise.all([
      removeAll(member, [...ids, ids[0] ?? '']),
      removeAll(member, [...ids].reverse()),
    ]);
    for (const { status, body } of answers) {
      expect(status).toBe(202);
      expect(body.deleting).toEqual(mine.map(({ id }) => id).sort());
      expect(body.refused).toEqual(
        [foreign.id, missing].sort().map((sessionId) => ({ sessionId, code: 'not_found' })),
      );
    }
    expect(await jobs()).toHaveLength(2);
    expect(await audited('session.delete')).toHaveLength(2);
    expect(await stored(foreign)).toBe('open');
    expect(await dumpOrganization(api.db.owner, api.globex.organizationId)).toEqual(before);

    expect((await removeAll(admin, [foreign.id])).body.deleting).toEqual([foreign.id]);
  });

  it('knows nothing of another organization', async () => {
    const session = await api.createSession(admin);
    // Somebody who may delete everything there, asked through the other organization.
    const memberships = api.db.owner.updateTable('memberships').set({ role: 'admin' });
    await memberships.where('organization_id', '=', api.globex.organizationId).execute();
    const answer = await admin.call<SessionsDeleting>('POST', '/api/v1/orgs/globex/sessions/delete', {
      sessionIds: [session.id],
    });
    const refused = [{ sessionId: session.id, code: 'not_found' }];
    expect(answer).toMatchObject({ status: 202, body: { deleting: [], refused } });
    expect(await stored(session)).toBe('open');
    expect(await jobs()).toEqual([]);
  });

  it('refuses an empty list, and one that is too long', async () => {
    expect(said(await removeAll(member, []))).toBe('400 validation_failed');
    const many = Array.from({ length: 201 }, () => randomUUID());
    expect(said(await removeAll(member, many))).toBe('400 validation_failed');
  });
});

describe('deletions that are not done', () => {
  it('counts them, and those that wait for long', async () => {
    const count = async (browser: TestBrowser, owner: string) =>
      (await browser.get<SessionDeletions>(`${ORG}/session-deletions?owner=${owner}`)).body;
    await remove(member, await api.createSession(member));
    await remove(admin, await api.createSession(admin));
    expect(await count(member, 'me')).toEqual({ deleting: 1, delayed: 0 });
    expect(await count(admin, 'all')).toEqual({ deleting: 2, delayed: 0 });
    api.clock.advance(601);
    expect(await count(admin, 'all')).toEqual({ deleting: 2, delayed: 2 });
    expect(said(await member.get(`${ORG}/session-deletions?owner=all`))).toBe('403 forbidden');
  });
});
