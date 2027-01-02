import { Session } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation } from '../support/conversation.ts';
import { EventStream } from '../support/event-stream.ts';
import { join } from '../support/people.ts';
import { PROMPT, until } from '../support/settings.ts';

it('compacts a conversation, which goes on as the same one, also after a pause', async () => {
  const person = await join(await Browser.signIn('admin'), 'compaction');
  const conversation = await Conversation.start(person, '/remember colour=teal');
  const first = await conversation.firstTurn();
  await conversation.answer(first);
  const { id, harness_session_ref: reference } = await conversation.machine();
  expect(reference).toBe(`fake-${first}`);

  const asked = await conversation.send('/compact keep the colour');
  await conversation.answer(asked);
  await conversation.answer(await conversation.send('/compact'));
  // The harness does it by itself, in the middle of a turn that goes on.
  expect(await conversation.ask('/autocompact\nGo on')).toContain('Echo: Go on');
  const markers = conversation.stream.all('conversation.compacted');
  const summary = 'What was said until now, in short.';
  const sizes = { tokensBefore: 180_000, tokensAfter: 6_000 };
  expect(markers).toMatchObject([
    { trigger: 'manual', turnId: asked, summary: `${summary} Kept: keep the colour`, ...sizes },
    { trigger: 'manual', summary, ...sizes },
    { trigger: 'auto', summary, ...sizes },
  ]);

  // Who opens the session now sees where it was compacted, too.
  const fresh = await EventStream.open(person, `${conversation.path}/events`);
  const snapshot = await fresh.next('snapshot', PROMPT);
  fresh.close();
  const seen = snapshot.timeline.map(({ event }) => event);
  expect(seen.filter(({ type }) => type === 'conversation.compacted')).toEqual(markers);

  await until('the machine to rest', PROMPT, async () => !(await conversation.machine()).working);
  await person.post(`${conversation.path}/machine/pause`, Session);
  await conversation.machineToBe('paused');
  expect(await conversation.ask('/recall colour')).toBe('teal');
  // Neither a new machine nor a conversation that was told again.
  expect(await conversation.machine()).toMatchObject({ id, harness_session_ref: reference });
});
