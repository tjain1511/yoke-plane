import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation } from '../support/conversation.ts';
import { DESTROY_DELAY, LIFETIME, plusSeconds, waitUntil } from '../support/settings.ts';
import { localMachines, type MachineRow, machinesOf, turnRow } from '../support/stack.ts';

function expectDestroyedOnTime(machine: MachineRow): void {
  const deadline = plusSeconds(machine.created_at, LIFETIME);
  expect(machine.lifetime_deadline_at).toEqual(deadline);
  expect(machine.destroyed_at?.getTime()).toBeGreaterThanOrEqual(deadline.getTime());
  expect(machine.destroyed_at?.getTime()).toBeLessThan(plusSeconds(deadline, DESTROY_DELAY).getTime());
}

it('destroys a machine at its deadline and continues on a new one from the messages (R4, R5)', async () => {
  const ticket = `SYN-${randomUUID().slice(0, 8)}`;
  const member = await Browser.signIn('member');
  const conversation = await Conversation.start(member, `/remember ticket=${ticket}`);
  const firstTurn = await conversation.firstTurn();
  await conversation.answer(firstTurn);
  const old = await conversation.machine();
  expect([...(await localMachines()).keys()]).toContain(old.machine_key);

  // Activity shortly before the deadline, on a machine that has been paused meanwhile.
  await waitUntil(plusSeconds(old.lifetime_deadline_at, -12));
  expect(await conversation.ask('/recall ticket')).toBe(ticket);
  expect((await conversation.machine()).id).toBe(old.id);

  await waitUntil(old.lifetime_deadline_at);
  const destroyed = await conversation.machineToBe('destroyed', DESTROY_DELAY);
  expect(destroyed.id).toBe(old.id);
  expectDestroyedOnTime(destroyed);
  expect([...(await localMachines()).keys()]).not.toContain(old.machine_key);

  // The fact was on the destroyed disk. The fake harness finds it only in the restored messages.
  const recall = await conversation.send('/recall ticket');
  expect(await conversation.answer(recall)).toBe(ticket);
  expect((await turnRow(recall)).generation).toBe(2);
  const [first, second, ...more] = await machinesOf(conversation.id);
  expect(more).toEqual([]);
  expect(first).toMatchObject({ status: 'destroyed', harness_session_ref: `fake-${firstTurn}` });
  expect(second).toMatchObject({ status: 'running', harness_session_ref: `fake-${recall}` });
  expect((await conversation.session()).id).toBe(conversation.id);
});
