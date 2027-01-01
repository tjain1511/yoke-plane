import { AccessOpened, Session } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation } from '../support/conversation.ts';
import { DESTROY_DELAY, PROMPT, START, until } from '../support/settings.ts';
import { machinesOf } from '../support/stack.ts';
import { watchTerminal } from '../support/terminal.ts';

const WAKE = { startNew: false };

/** Runs a command in a shell of the machine and waits for what it prints. */
async function inShell(conversation: Conversation, command: string, expected: string): Promise<void> {
  const { browser, path } = conversation;
  const opened = await browser.post(`${path}/access`, AccessOpened, { kind: 'terminal' });
  const { seen, type } = watchTerminal(browser, opened);
  await until('the shell', PROMPT, () => seen.frames.some((frame) => frame.type === 'ready'));
  type(`${command}\r`);
  await until(`"${expected}" in the terminal`, PROMPT, () => seen.text.includes(expected));
}

it('pauses and wakes a machine without a message, and starts a new one only when asked', async () => {
  const member = await Browser.signIn('member');
  const conversation = await Conversation.start(member, '/write note.txt kept-on-the-disk');
  await conversation.answer(await conversation.firstTurn());
  const { path } = conversation;
  const first = await until('the runtime to report that it rests', PROMPT, async () => {
    const machine = await conversation.machine();
    return !machine.working && machine;
  });

  expect((await member.post(`${path}/machine/pause`, Session)).machine?.status).toBe('pausing');
  await conversation.machineToBe('paused');
  expect(await member.refusal(`${path}/access`, post({ kind: 'terminal' }))).toBe('409 machine_not_running');
  await member.post(`${path}/machine/wake`, Session, WAKE);
  expect(await conversation.machineToBe('running', START)).toMatchObject({ id: first.id, generation: 1 });
  await inShell(conversation, 'cat note.txt', 'kept-on-the-disk');
  expect((await conversation.messages()).filter(({ role }) => role === 'user')).toHaveLength(1);

  // Ended and opened again: there is nothing to wake.
  await conversation.end();
  await conversation.machineToBe('destroyed', DESTROY_DELAY);
  expect(await member.refusal(`${path}/machine/wake`, post(WAKE))).toBe('409 session_closed');
  await member.call(path, { ...post({ status: 'open' }), method: 'PATCH' });
  expect(await member.refusal(`${path}/machine/wake`, post(WAKE))).toBe('409 machine_gone');
  await member.post(`${path}/machine/wake`, Session, { startNew: true });
  expect(await conversation.machineToBe('running', START)).toMatchObject({ generation: 2 });
  await inShell(conversation, 'cat note.txt || echo "gone-$((40 + 2))"', 'gone-42');
  expect(await machinesOf(conversation.id)).toHaveLength(2);
});
