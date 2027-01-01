import { randomUUID } from 'node:crypto';
import type { ConversationCleared, Session } from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, currentMachine, moveMachine, notifyMachine, startRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';

let api: TestApi;
let member: TestBrowser;
beforeAll(async () => {
  api = await startTestApi();
  member = await api.browser('member@example.test');
});
afterAll(() => api.close());

type Ref = Pick<Session, 'id'>;
const pathOf = ({ id }: Ref) => `${ORG}/sessions/${id}`;
const clear = <T = ConversationCleared>(browser: TestBrowser, session: Ref, key?: string) =>
  browser.post<T>(`${pathOf(session)}/clear`, undefined, key);
const said = ({ status, body }: { status: number; body: unknown }) =>
  `${String(status)} ${(body as { error?: { code: string } }).error?.code ?? 'ok'}`;
const bodies = async (session: Ref) => {
  const { body } = await member.get<{ items: { body: string }[] }>(`${pathOf(session)}/messages`);
  return body.items.map((message) => message.body);
};
/** Sends a message and returns what the agent answered. */
async function ask(session: Ref, text: string): Promise<string | undefined> {
  const { turnId } = await api.post(member, session.id, text);
  await notifyMachine(api, await currentMachine(api, session.id));
  await until(async () => {
    const { body } = await member.get<{ status: string }>(`${pathOf(session)}/turns/${turnId}`);
    return body.status === 'completed';
  }, 'the turn to complete');
  return (await bodies(session)).at(-1);
}
const clearedEvents = async (session: Ref) => {
  const rows = await api.db.owner
    .selectFrom('events')
    .select('payload')
    .where('session_id', '=', session.id)
    .execute();
  return rows.filter(({ payload }) => payload.type === 'session.cleared');
};

it('lets the agent forget, and keeps the files, the machine and the messages', async () => {
  const session = await api.createSession(member);
  const { machine, token } = await bootMachine(api, session.id);
  const runtime = await startRuntime(api, token);
  try {
    await ask(session, '/remember colour=teal');
    await ask(session, '/write note.txt kept');
    expect(await ask(session, '/recall colour')).toBe('teal');
    const before = await bodies(session);

    expect(await clear(member, session)).toMatchObject({ status: 200, body: { cleared: true } });
    expect(await bodies(session)).toEqual(before);
    expect(await ask(session, '/recall colour')).toBe('UNKNOWN');
    expect(await ask(session, '/read note.txt')).toContain('kept');
    expect(await currentMachine(api, session.id)).toMatchObject({ id: machine.id, generation: 1 });
  } finally {
    await runtime.stop();
  }

  // A later machine is told of what was said since, and of nothing before.
  await moveMachine(api, await currentMachine(api, session.id), ['end', 'gone']);
  const next = await bootMachine(api, session.id);
  const second = await startRuntime(api, next.token);
  try {
    expect(await ask(session, '/recall colour')).toBe('UNKNOWN');
  } finally {
    await second.stop();
  }
});

it('draws one line for one Idempotency-Key, and none where nothing was said', async () => {
  const session = await api.createSession(member);
  expect((await clear(member, session)).body).toEqual({ cleared: false });
  const { turnId } = await api.post(member, session.id, 'hello');
  await member.post(`${pathOf(session)}/turns/${turnId}/interrupt`);
  const key = randomUUID();
  const answers = await Promise.all([clear(member, session, key), clear(member, session, key)]);
  expect(answers.map(({ body }) => body)).toEqual([{ cleared: true }, { cleared: true }]);
  expect((await clear(member, session)).body).toEqual({ cleared: false });
  expect(await clearedEvents(session)).toMatchObject([{ payload: { throughSeq: 1 } }]);
  const entries = (await api.audit()).filter(({ action }) => action === 'session.clear');
  expect(entries.at(-1)).toMatchObject({ outcome: 'ok', detail: { throughSeq: 1 } });
  expect(JSON.stringify(entries)).not.toContain('hello');
});

describe('a clear is refused', () => {
  it('while a turn is queued or running, and in an archived session', async () => {
    const session = await api.createSession(member);
    const { turnId } = await api.post(member, session.id, 'hello');
    expect(said(await clear(member, session))).toBe('409 session_busy');
    await member.post(`${pathOf(session)}/turns/${turnId}/interrupt`);
    await member.call('PATCH', pathOf(session), { status: 'archived' });
    expect(said(await clear(member, session))).toBe('409 session_closed');
    expect(await clearedEvents(session)).toEqual([]);
  });

  it('to everybody who may not send messages', async () => {
    const session = await api.createSession(member);
    for (const [email, answer] of [
      ['admin@example.test', '403 forbidden'],
      ['viewer@example.test', '403 forbidden'],
      ['member2@example.test', '404 not_found'],
    ] as const) {
      expect(said(await clear(await api.browser(email), session)), email).toBe(answer);
    }
  });
});
