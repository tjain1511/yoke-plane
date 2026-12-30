import type { SessionEvent } from '@yoke/contracts';
import { beforeAll, expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation } from '../support/conversation.ts';
import { EventStream } from '../support/event-stream.ts';
import { PROMPT, START, until } from '../support/settings.ts';
import { machinesOf, turnRow } from '../support/stack.ts';

let member: Browser;
beforeAll(async () => {
  member = await Browser.signIn('member');
});

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const label = (event: SessionEvent): string =>
  event.type === 'message.delta'
    ? event.text
    : event.type === 'machine.status'
      ? event.machine.status
      : event.type;

it('streams a conversation, and continues it on the same machine (R2, R7)', async () => {
  const conversation = await Conversation.start(member, 'one two');
  // What a browser gets that opens the session now, wherever the machine has got to.
  const fresh = await EventStream.open(member, `${conversation.path}/events`);
  const first = await conversation.firstTurn();
  expect(await conversation.answer(first)).toBe('Echo: one two');

  expect(conversation.stream.events.map(label)).toEqual([
    'message.created',
    'requested',
    'provisioning',
    'booting',
    'running',
    'turn.started',
    // The harness reports the name of its own session.
    'session.updated',
    'Echo:',
    ' one',
    ' two',
    'message.completed',
    'turn.completed',
  ]);
  expect(conversation.stream.ids).toEqual(range(1, 12));

  await fresh.next('turn.completed', PROMPT);
  fresh.close();
  const [snapshot] = fresh.events;
  if (snapshot?.type !== 'snapshot') throw new Error('the stream does not begin with a snapshot');
  expect(snapshot.session.id).toBe(conversation.id);
  expect(snapshot.messages.map(({ body }) => body)).toEqual(['one two']);
  // The snapshot and what follows it add up to the whole story.
  expect(fresh.ids).toEqual(range(fresh.ids[0] ?? 0, 12));
  expect(fresh.events.slice(1)).toEqual(conversation.stream.events.slice(-(fresh.events.length - 1)));

  const before = await conversation.machine();
  expect(before.harness_session_ref).toBe(`fake-${first}`);
  const second = await conversation.send('/remember colour=teal');
  expect(await conversation.answer(second)).toBe('Remembered colour');
  expect(await conversation.ask('/recall colour')).toBe('teal');
  expect(await machinesOf(conversation.id)).toMatchObject([
    { id: before.id, generation: 1, status: 'running', harness_session_ref: `fake-${first}` },
  ]);
  expect((await turnRow(second)).generation).toBe(1);

  const messages = await conversation.messages();
  expect(messages.map(({ seq, role, body }) => [seq, role, body])).toEqual([
    [1, 'user', 'one two'],
    [2, 'assistant', 'Echo: one two'],
    [3, 'user', '/remember colour=teal'],
    [4, 'assistant', 'Remembered colour'],
    [5, 'user', '/recall colour'],
    [6, 'assistant', 'teal'],
  ]);
});

it('interrupts a running turn, and runs the next message normally (R7)', async () => {
  const conversation = await Conversation.start(member, '/slow 60');
  const turnId = await conversation.firstTurn();
  await conversation.stream.next('message.delta', START);
  expect(await member.refusal(`${conversation.path}/turns/${turnId}/interrupt`, post())).toBe('ok');
  const interrupted = { type: 'turn.interrupted', reason: 'user' };
  expect(await conversation.turnEnd(turnId, PROMPT)).toMatchObject(interrupted);
  // The harness ends the turn with the error `interrupted`, which the api turns into this status. The
  // row's own error is for causes that the status does not tell.
  expect(await turnRow(turnId)).toMatchObject({ status: 'interrupted', error: null });
  expect(await member.refusal(`${conversation.path}/turns/${turnId}/interrupt`, post())).toBe(
    '409 turn_not_running',
  );
  expect(await conversation.ask('still there?')).toBe('Echo: still there?');
  expect(await machinesOf(conversation.id)).toHaveLength(1);
});

it('keeps working while nobody watches, and delivers what was missed exactly once (R6)', async () => {
  const conversation = await Conversation.start(member, '/slow 8');
  const turnId = await conversation.firstTurn();
  await conversation.stream.next('message.delta', START, ({ text }) => text.trim() === 'tick-10');
  conversation.stream.close();
  const { events: seen, ids: seenIds } = conversation.stream;
  expect(seen.some(({ type }) => type === 'turn.completed')).toBe(false);

  await until('the turn to complete', 8 + PROMPT, async () => (await turnRow(turnId)).status === 'completed');
  const rest = await EventStream.open(member, `${conversation.path}/events`, seenIds.at(-1));
  await rest.next('turn.completed', PROMPT);
  rest.close();

  const ids = [...seenIds, ...rest.ids];
  expect(ids).toEqual(range(1, ids.length));
  const ticks = [...seen, ...rest.events].flatMap((e) => (e.type === 'message.delta' ? [e.text.trim()] : []));
  expect(ticks).toEqual(range(1, 80).map((n) => `tick-${String(n)}`));
});
