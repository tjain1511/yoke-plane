import { randomUUID } from 'node:crypto';
import { SessionsDeleting } from '@yoke/contracts';
import { expect, it, onTestFinished } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { DESTROY_DELAY, PROMPT, until } from '../support/settings.ts';
import { localMachines, machinesOf, tablesContaining } from '../support/stack.ts';

it('deletes sessions with their machines, and leaves nothing of what was said', async () => {
  const member = await Browser.signIn('member');
  const said = `said-${randomUUID()}`;
  const conversations = await Promise.all([
    Conversation.start(member, `/write note.txt ${said}`, { keepOpen: true }),
    Conversation.start(member, `/write note.txt ${said}`, { keepOpen: true }),
  ]);
  onTestFinished(() => {
    for (const { stream } of conversations) stream.close();
  });
  for (const conversation of conversations) await conversation.answer(await conversation.firstTurn());
  const ids = conversations.map(({ id }) => id);
  const machines = (await Promise.all(ids.map((id) => machinesOf(id)))).flat();
  expect(machines).toHaveLength(2);
  expect(await tablesContaining(said)).not.toEqual([]);

  const answer = await member.post(`${ORG}/sessions/delete`, SessionsDeleting, { sessionIds: ids });
  expect(answer).toEqual({ deleting: [...ids].sort(), refused: [] });
  for (const { path } of conversations) {
    expect(await member.refusal(path)).toBe('404 not_found');
    expect(await member.refusal(`${path}/messages`, post({ body: 'again' }))).toBe('404 not_found');
  }
  await until('everything that was said to be gone', DESTROY_DELAY + PROMPT, async () => {
    return (await tablesContaining(said)).length === 0;
  });
  const left = await localMachines();
  for (const { machine_key: key } of machines) expect([...left.keys()]).not.toContain(key);
  expect((await Promise.all(ids.map((id) => machinesOf(id)))).flat().map(({ status }) => status)).toEqual([
    'destroyed',
    'destroyed',
  ]);
});
