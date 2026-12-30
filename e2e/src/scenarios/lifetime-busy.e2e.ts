import { expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation } from '../support/conversation.ts';
import { DESTROY_DELAY, LIFETIME, plusSeconds, START, waitUntil } from '../support/settings.ts';
import { localMachines, turnRow } from '../support/stack.ts';

it('destroys a machine at its deadline even in the middle of a turn (R4)', async () => {
  const member = await Browser.signIn('member');
  const conversation = await Conversation.start(member, `/slow ${String(LIFETIME * 2)}`);
  const turnId = await conversation.firstTurn();
  await conversation.stream.next('message.delta', START);
  const { lifetime_deadline_at: deadline, machine_key: key } = await conversation.machine();

  await waitUntil(plusSeconds(deadline, -2));
  expect(await conversation.machine()).toMatchObject({ status: 'running', working: true });
  expect((await turnRow(turnId)).status).toBe('running');

  await waitUntil(deadline);
  const destroyed = await conversation.machineToBe('destroyed', DESTROY_DELAY);
  expect(destroyed.lifetime_deadline_at).toEqual(plusSeconds(destroyed.created_at, LIFETIME));
  expect(destroyed.destroyed_at?.getTime()).toBeGreaterThanOrEqual(deadline.getTime());
  expect(destroyed.destroyed_at?.getTime()).toBeLessThan(plusSeconds(deadline, DESTROY_DELAY).getTime());
  const interrupted = { type: 'turn.interrupted', reason: 'machine_expired' };
  expect(await conversation.turnEnd(turnId)).toMatchObject(interrupted);
  expect(await turnRow(turnId)).toMatchObject({ status: 'interrupted', error: 'machine_expired' });
  expect([...(await localMachines()).keys()]).not.toContain(key);
});
