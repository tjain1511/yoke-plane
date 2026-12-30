import type { SessionEvent, SessionEventEnvelope } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation } from '../support/conversation.ts';
import { EventStream } from '../support/event-stream.ts';
import { PROMPT, START } from '../support/settings.ts';

const TOOL = '/tool github create_issue {"title":"x"}';

/** One line for what a person sees of an event, and nothing for the rest. */
function told({ event }: SessionEventEnvelope): string[] {
  switch (event.type) {
    case 'message.created':
      return [`asked ${event.message.body}`];
    case 'tool.requested':
      return [`called ${event.tool}`];
    case 'approval.required':
    case 'approval.resolved':
      return [`approval ${event.approval.status}`];
    case 'tool.completed':
      return [event.ok ? 'call succeeded' : 'call failed'];
    case 'turn.completed':
    case 'turn.interrupted':
    case 'turn.failed':
      return [event.type];
    default:
      return [];
  }
}

it('shows everything that happened to someone who opens the session later (R6)', async () => {
  const member = await Browser.signIn('member');
  const conversation = await Conversation.start(member, 'hello', { permissionMode: 'ask' });
  const { path, stream } = conversation;
  await conversation.answer(await conversation.firstTurn());

  for (const decision of ['allow', 'deny'] as const) {
    const turnId = await conversation.send(TOOL);
    const approval = await conversation.approval(turnId);
    const call = stream.all('tool.requested').find((event) => event.turnId === turnId);
    expect(approval.callId).toBe(call?.callId);
    expect(await conversation.decide(approval, decision)).toBe('ok');
    await conversation.turnEnd(turnId, PROMPT);
  }
  const failed = await conversation.send('/fail boom');
  expect(await conversation.turnEnd(failed)).toMatchObject({ type: 'turn.failed', error: 'boom' });

  const stopped = await conversation.send('/slow 60');
  await stream.next('message.delta', START, ({ turnId, text }) => turnId === stopped && text.includes('3'));
  // Opened while the answer is written: the text so far is there, and the rest follows without a gap.
  const during = await EventStream.open(member, `${path}/events`);
  await during.next('message.delta', PROMPT);
  expect(await member.refusal(`${path}/turns/${stopped}/interrupt`, post())).toBe('ok');
  await during.next('turn.interrupted', PROMPT);
  during.close();
  await conversation.turnEnd(stopped, PROMPT);

  const fresh = await EventStream.open(member, `${path}/events`);
  const snapshot = await fresh.next('snapshot', PROMPT);

  expect(snapshot.timeline.flatMap(told)).toEqual([
    'asked hello',
    'turn.completed',
    `asked ${TOOL}`,
    'called create_issue',
    'approval pending',
    'approval allowed',
    'call succeeded',
    'turn.completed',
    `asked ${TOOL}`,
    'called create_issue',
    'approval pending',
    'approval denied',
    'call failed',
    'turn.completed',
    'asked /fail boom',
    'turn.failed',
    'asked /slow 60',
    'turn.interrupted',
  ]);
  expect(snapshot).toMatchObject({ hasMore: false, activeTurn: null, pendingApprovals: [] });

  // What was written before it was stopped is the same for everyone.
  const textOf = (events: SessionEvent[]) =>
    events.flatMap((e) => (e.type === 'message.delta' && e.turnId === stopped ? e.text : [])).join('');
  const written = textOf(stream.events);
  expect(written).toContain('tick-3');
  expect(textOf(snapshot.timeline.map(({ event }) => event))).toBe(written);
  const [first, ...rest] = during.events;
  if (first?.type !== 'snapshot') throw new Error('the stream does not begin with a snapshot');
  expect(first.activeTurn).toEqual({ id: stopped, status: 'running', waiting: false });
  const partial = textOf(first.timeline.map(({ event }) => event));
  expect(partial).toContain('tick-3');
  expect(partial + textOf(rest)).toBe(written);

  const last = fresh.ids[0] ?? 0;
  expect(last).toBe(stream.ids.at(-1));
  expect(await conversation.ask('and now?')).toBe('Echo: and now?');
  await fresh.next('turn.completed', PROMPT);
  fresh.close();
  expect(fresh.ids).toEqual(fresh.ids.map((_, index) => last + index));
  expect(fresh.events[1]).toMatchObject({ type: 'message.created', message: { body: 'and now?' } });
});
