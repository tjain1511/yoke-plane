import { SessionDeletions, SessionsDeleting, UsageReport } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { join } from '../support/people.ts';
import { DESTROY_DELAY, PROMPT, until } from '../support/settings.ts';
import { localMachines } from '../support/stack.ts';

// `delete.e2e.ts` looks for what was said in the whole database. This is what the person is told meanwhile.

it('deletes a session of one person only, and keeps what it used', async () => {
  const admin = await Browser.signIn('admin');
  const [owner, other] = await Promise.all([join(admin, 'deletion'), join(admin, 'deletion2')]);
  const conversation = await Conversation.start(owner, 'Hello\n/usage 1200000 90000', { keepOpen: true });
  await conversation.answer(await conversation.firstTurn());
  conversation.stream.close();
  const { id, path } = conversation;
  const { machine_key: machine } = await conversation.machine();
  expect([...(await localMachines()).keys()]).toContain(machine);
  const used = async () => {
    const { rows, tokens } = await owner.get(`${ORG}/usage`, UsageReport);
    return { machines: rows[0]?.machines, turns: rows[0]?.turns, tokens: tokens.total };
  };
  const before = await used();
  expect(before.tokens.inputTokens).toBeGreaterThanOrEqual(1_200_000);

  const deletions = () => owner.get(`${ORG}/session-deletions`, SessionDeletions);
  expect(await deletions()).toEqual({ deleting: 0, delayed: 0 });
  expect(await other.refusal(path, { method: 'DELETE' })).toBe('404 not_found');
  expect(await other.post(`${ORG}/sessions/delete`, SessionsDeleting, { sessionIds: [id] })).toEqual({
    deleting: [],
    refused: [{ sessionId: id, code: 'not_found' }],
  });
  expect((await conversation.session()).status).toBe('open');

  expect(await owner.refusal(path, { method: 'DELETE' })).toBe('ok');
  expect(await owner.refusal(path)).toBe('404 not_found');
  // Until the machine is gone, the page says that something is left.
  expect(await deletions()).toEqual({ deleting: 1, delayed: 0 });
  await until('the deletion to be done', DESTROY_DELAY + PROMPT, async () => {
    return (await deletions()).deleting === 0;
  });
  expect([...(await localMachines()).keys()]).not.toContain(machine);
  expect(await used()).toEqual(before);
});
