import type { Message, Session } from '@yoke/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, currentMachine, notifyMachine, startRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';

let api: TestApi;
let member: TestBrowser;
beforeAll(async () => {
  api = await startTestApi();
  member = await api.browser('member@example.test');
});
afterAll(() => api.close());

const pathOf = ({ id }: Pick<Session, 'id'>, rest: string) => `${ORG}/sessions/${id}/${rest}`;
const say = (session: Session, body: string, more: object = {}) =>
  member.post<{ turnId: string; error?: { code: string; message: string } }>(pathOf(session, 'messages'), {
    body,
    ...more,
  });
const turnIs = (session: Session, turnId: string, wanted: string) =>
  until(async () => {
    const { body } = await member.get<{ status: string }>(pathOf(session, `turns/${turnId}`));
    return body.status === wanted;
  }, `the turn to be ${wanted}`);
const eventsOf = async (session: Session, turnId: string) => {
  const rows = await api.db.owner
    .selectFrom('events')
    .select('payload')
    .where('session_id', '=', session.id)
    .orderBy('seq')
    .execute();
  return rows.flatMap(({ payload }) => ('turnId' in payload && payload.turnId === turnId ? [payload] : []));
};

it('compacts in a turn of its own, and says so in the conversation', async () => {
  const session = await api.createSession(member);
  const runtime = await startRuntime(api, (await bootMachine(api, session.id)).token);
  try {
    const send = async (text: string, more: object = {}) => {
      const { status, body } = await say(session, text, more);
      expect(status).toBe(202);
      await notifyMachine(api, await currentMachine(api, session.id));
      return body.turnId;
    };
    // Nothing can be made shorter before there is something.
    const early = await send('/compact');
    await turnIs(session, early, 'failed');
    expect(await eventsOf(session, early)).toContainEqual(
      expect.objectContaining({
        type: 'turn.failed',
        error: expect.stringContaining('nothing to compact') as string,
      }),
    );

    await turnIs(session, await send('/remember colour=teal'), 'completed');
    const turnId = await send('/compact keep the colour');
    await turnIs(session, turnId, 'completed');
    expect(await eventsOf(session, turnId)).toContainEqual({
      ...{ v: 1, type: 'conversation.compacted', turnId, trigger: 'manual' },
      summary: expect.stringContaining('Kept: keep the colour') as string,
      ...{ tokensBefore: 180_000, tokensAfter: 6_000 },
    });
    const { body } = await member.get<{ items: Message[] }>(pathOf(session, 'messages'));
    expect(body.items.map((message) => message.body)).toContain('/compact keep the colour');

    const full = await send('/autocompact\n/recall colour');
    await turnIs(session, full, 'completed');
    const types = (await eventsOf(session, full)).map(({ type }) => type);
    expect(types).toContain('conversation.compacted');
    expect(types.indexOf('conversation.compacted')).toBeLessThan(types.indexOf('message.completed'));

    // It neither goes into the turn that runs, nor holds up what the agent can read there.
    const slow = await send('/slow 2');
    await turnIs(session, slow, 'running');
    const compact = await send('/compact', { sendNow: true });
    const hurried = await send('hello', { sendNow: true });
    const refused = await member.post(pathOf(session, `turns/${compact}/send-now`));
    expect(refused).toMatchObject({
      status: 409,
      body: { error: { details: { reason: 'own_turn' } } },
    });
    await turnIs(session, hurried, 'joined');
    await turnIs(session, slow, 'completed');
    await turnIs(session, compact, 'completed');
  } finally {
    await runtime.stop();
  }
});

it('refuses what the harness has no way for, instead of sending it as words', async () => {
  const session = await api.createSession(member);
  await api.db.owner.updateTable('sessions').set({ harness: 'codex' }).where('id', '=', session.id).execute();
  const told = await say(session, '/compact keep the notes');
  expect(told).toMatchObject({ status: 422, body: { error: { code: 'compaction_not_supported' } } });
  expect(told.body.error?.message).toContain('takes no instructions');
  const about = { turnId: session.id, activityId: 'agent-1' };
  expect((await say(session, '/compact', { about })).body.error?.code).toBe('compaction_not_supported');
  const { body } = await member.get<{ items: Message[] }>(pathOf(session, 'messages'));
  expect(body.items).toEqual([]);
});

it('says of each harness what it can do', async () => {
  const { body } = await member.get<{ items: { harness: string; compaction: object }[] }>(
    `${ORG}/harness-models`,
  );
  const offered = Object.fromEntries(body.items.map(({ harness, compaction }) => [harness, compaction]));
  expect(offered['fake']).toEqual({ manual: true, instructions: true });
  if ('codex' in offered) expect(offered['codex']).toEqual({ manual: true, instructions: false });
});
