import type { CreatedApiToken, Session, SessionListItem } from '@yoke/contracts';
import { createApproval, setTurnStatus, setTurnWaiting, withTenant } from '@yoke/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';

const ORG = '/api/v1/orgs/acme';
interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
beforeAll(async () => {
  api = await startTestApi();
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
});
afterAll(() => api.close());

const list = async (browser: TestBrowser, query = '') =>
  (await browser.get<Page<SessionListItem>>(`${ORG}/sessions?${query}`)).body;
const create = async (title: string): Promise<Session> => {
  api.clock.advance(1);
  return api.createSession(member, { title });
};
const put = (browser: TestBrowser, session: Session, mark: 'pin' | 'seen') =>
  browser.call('PUT', `${ORG}/sessions/${session.id}/${mark}`);
const unpin = (browser: TestBrowser, session: Session) =>
  browser.call('DELETE', `${ORG}/sessions/${session.id}/pin`);

/** A turn of the session that ends now. */
async function answer(session: Session, status: 'completed' | 'failed' | 'interrupted' = 'completed') {
  const { turnId } = await api.post(member, session.id, 'go on');
  api.clock.advance(1);
  const now = api.clock.now();
  await withTenant(api.db.app, api.acme, async (trx) => {
    await setTurnStatus(trx, api.acme, { turnId, from: 'queued', to: 'dispatched', now });
    await setTurnStatus(trx, api.acme, { turnId, from: 'dispatched', to: 'running', now });
    const end = {
      turnId,
      from: 'running',
      to: status,
      now,
      ...(status === 'failed' && { error: 'It broke' }),
    } as const;
    expect((await setTurnStatus(trx, api.acme, end)).ok).toBe(true);
  });
  api.clock.advance(1);
  return turnId;
}

describe('pins', () => {
  it('belong to one person, and pinning or unpinning twice changes nothing', async () => {
    const session = await create('Shared look');
    expect((await put(admin, session, 'pin')).status).toBe(204);
    expect((await put(admin, session, 'pin')).status).toBe(204);
    const seenBy = async (browser: TestBrowser, query: string) =>
      (await list(browser, query)).items.find(({ id }) => id === session.id)?.pinned;
    expect(await seenBy(admin, 'owner=all&limit=100')).toBe(true);
    expect(await seenBy(member, 'limit=100')).toBe(false);
    expect((await unpin(admin, session)).status).toBe(204);
    expect((await unpin(admin, session)).status).toBe(204);
    expect(await seenBy(admin, 'owner=all&limit=100')).toBe(false);
  });

  it('split the list in two, each with pages of its own that miss and repeat nothing', async () => {
    const sessions: Session[] = [];
    for (let index = 0; index < 7; index += 1) sessions.push(await create(`Split ${String(index)}`));
    const pinned = [sessions[1], sessions[4], sessions[5]].filter((session) => session !== undefined);
    for (const session of pinned) await put(member, session, 'pin');
    const walk = async (which: string) => {
      const ids: string[] = [];
      let cursor: string | null = '';
      while (cursor !== null) {
        const next: string = cursor === '' ? '' : `&cursor=${cursor}`;
        const page: Page<SessionListItem> = await list(member, `search=split&limit=2${which}${next}`);
        ids.push(...page.items.map(({ id }) => id));
        cursor = page.nextCursor;
      }
      return ids;
    };
    const newestFirst = sessions.map(({ id }) => id).reverse();
    const isPinned = (id: string) => pinned.some((session) => session.id === id);
    expect(await walk('&pinned=only')).toEqual(newestFirst.filter(isPinned));
    expect(await walk('&pinned=without')).toEqual(newestFirst.filter((id) => !isPinned(id)));
    // Without the filter it stays one list by activity.
    expect(await walk('')).toEqual(newestFirst);
  });

  it('are only for sessions that the person may read, and only for a browser', async () => {
    const others = await api.createSession(admin);
    for (const mark of ['pin', 'seen'] as const) {
      expect((await put(member, others, mark)).status).toBe(404);
    }
    expect((await unpin(member, others)).status).toBe(404);
    expect((await admin.call('PUT', `/api/v1/orgs/globex/sessions/${others.id}/pin`)).status).toBe(404);

    const { body } = await member.post<CreatedApiToken>('/api/v1/me/tokens', {
      organizationId: api.acme.organizationId,
      name: 'Marks',
      scopes: ['session.read_own'],
    });
    const own = await create('For a program');
    expect((await put(api.program(body.token), own, 'pin')).status).toBe(403);
    expect((await put(member, own, 'pin')).status).toBe(204);
  });

  it('leave no trace in the audit log or in the events of the session', async () => {
    const session = await create('Quiet');
    const before = (await api.audit()).length;
    await put(member, session, 'pin');
    await put(member, session, 'seen');
    await unpin(member, session);
    expect((await api.audit()).length).toBe(before);
    const events = await api.db.owner
      .selectFrom('events')
      .select('id')
      .where('session_id', '=', session.id)
      .execute();
    expect(events).toEqual([]);
  });
});

describe('what a list says about each session', () => {
  const marksOf = async (session: Session, browser = member, query = 'limit=100') => {
    const item = (await list(browser, query)).items.find(({ id }) => id === session.id);
    return item && { unread: item.unread, awaitingApproval: item.awaitingApproval };
  };

  it('an answer is unread until the person has the session open again', async () => {
    const session = await create('Unread');
    await answer(session);
    // Never opened: nobody was told that there is something to read.
    expect(await marksOf(session)).toMatchObject({ unread: false });
    await put(member, session, 'seen');
    expect(await marksOf(session)).toMatchObject({ unread: false });
    await answer(session);
    expect(await marksOf(session)).toMatchObject({ unread: true });
    // An admin who reads along has a mark of their own.
    expect(await marksOf(session, admin, 'owner=all&limit=100')).toMatchObject({ unread: false });
    await put(member, session, 'seen');
    expect(await marksOf(session)).toMatchObject({ unread: false });
    await answer(session, 'failed');
    expect(await marksOf(session)).toMatchObject({ unread: true });
  });

  it('a turn that somebody stopped is no answer', async () => {
    const session = await create('Stopped');
    await put(member, session, 'seen');
    await answer(session, 'interrupted');
    expect(await marksOf(session)).toMatchObject({ unread: false });
  });

  it('what goes on in it, which is not what its machine does', async () => {
    const session = await create('State');
    const stateOf = async () =>
      (await list(member, 'limit=100')).items.find(({ id }) => id === session.id)?.state;
    expect(await stateOf()).toBe('idle');
    await answer(session, 'failed');
    expect(await stateOf()).toBe('failed');
    const failure = async () =>
      (await list(member, 'limit=100')).items.find(({ id }) => id === session.id)?.turnFailure;
    expect(await failure()).toBe('It broke');
    const { turnId } = await api.post(member, session.id, 'again');
    expect(await stateOf()).toBe('queued');
    expect(await failure()).toBeNull();
    const now = api.clock.now();
    const inAcme = <T>(run: Parameters<typeof withTenant<T>>[2]) => withTenant(api.db.app, api.acme, run);
    await inAcme((trx) => setTurnStatus(trx, api.acme, { turnId, from: 'queued', to: 'dispatched', now }));
    await inAcme((trx) => setTurnStatus(trx, api.acme, { turnId, from: 'dispatched', to: 'running', now }));
    expect(await stateOf()).toBe('working');
    await inAcme((trx) => setTurnWaiting(trx, api.acme, { turnId, waitingSince: now, stopped: false }));
    expect(await stateOf()).toBe('background');
    // The next message waits for the turn at work, which is what counts.
    await api.post(member, session.id, 'and then');
    expect(await stateOf()).toBe('background');
    await inAcme((trx) => setTurnStatus(trx, api.acme, { turnId, from: 'running', to: 'completed', now }));
    expect(await stateOf()).toBe('queued');
    await member.call('PATCH', `${ORG}/sessions/${session.id}`, { status: 'archived' });
    const archived = (await list(member, 'status=archived&limit=100')).items;
    expect(archived.find(({ id }) => id === session.id)?.state).toBe('archived');
  });

  it('a question of the agent waits', async () => {
    const session = await create('Asks');
    const { turnId } = await api.post(member, session.id, 'ask me');
    expect(await marksOf(session)).toMatchObject({ awaitingApproval: false });
    await withTenant(api.db.app, api.acme, (trx) =>
      createApproval(trx, api.acme, {
        sessionId: session.id,
        turnId,
        callId: 'c1',
        source: 'harness',
        connector: 'shell',
        tool: 'run',
        arguments: {},
        expiresAt: new Date(api.clock.now().getTime() + 60_000),
      }),
    );
    expect(await marksOf(session)).toMatchObject({ awaitingApproval: true });
  });
});

it('finds sessions by a part of their title, taken literally', async () => {
  const percent = await create('Raise coverage to 90%');
  await create('Raise coverage to 900 lines');
  const find = async (words: string) =>
    (await list(member, `search=${encodeURIComponent(words)}`)).items.map(({ id }) => id);
  expect(await find('90%')).toEqual([percent.id]);
  expect(await find('  COVERAGE to ')).toHaveLength(2);
  expect(await find('cover_ge')).toEqual([]);
  expect(await find('\\')).toEqual([]);
  expect((await member.get(`${ORG}/sessions?search=%20`)).status).toBe(400);
});
