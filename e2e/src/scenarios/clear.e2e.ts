import { ConversationCleared } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation } from '../support/conversation.ts';
import { PROMPT } from '../support/settings.ts';

it('clears what the agent remembers, and nothing else', async () => {
  const member = await Browser.signIn('member');
  const conversation = await Conversation.start(member, '/remember colour=teal');
  await conversation.answer(await conversation.firstTurn());
  await conversation.ask('/write note.txt still-here');
  expect(await conversation.ask('/recall colour')).toBe('teal');
  const machine = await conversation.machine();
  const before = await conversation.messages();

  const clear = () => member.post(`${conversation.path}/clear`, ConversationCleared);
  expect(await clear()).toEqual({ cleared: true });
  expect(await conversation.stream.next('session.cleared', PROMPT)).toMatchObject({
    throughSeq: before.at(-1)?.seq,
  });
  expect(await clear()).toEqual({ cleared: false });
  expect(await conversation.messages()).toEqual(before);

  expect(await conversation.ask('/recall colour')).toBe('UNKNOWN');
  expect(await conversation.ask('/read note.txt')).toBe('still-here');
  expect(await conversation.machine()).toMatchObject({ id: machine.id, generation: 1 });
});
