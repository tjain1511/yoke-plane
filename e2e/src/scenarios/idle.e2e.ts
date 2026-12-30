import { expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation } from '../support/conversation.ts';
import { CLOCK_DELAY, IDLE, plusSeconds, PROMPT, until } from '../support/settings.ts';
import { localMachines, machinesOf, turnRow } from '../support/stack.ts';

it('pauses an idle machine, not a busy one, and continues on it (R3)', async () => {
  const conversation = await Conversation.start(await Browser.signIn('member'), '/remember colour=teal');
  await conversation.answer(await conversation.firstTurn());
  const idle = await until('the runtime to report that it rests', PROMPT, async () => {
    const machine = await conversation.machine();
    return !machine.working && machine;
  });
  // The deadline follows the end of the turn. An open event stream does not move it.
  const { lastActivityAt } = await conversation.session();
  expect(idle.idle_deadline_at).toEqual(plusSeconds(new Date(lastActivityAt), IDLE));

  const paused = await conversation.machineToBe('paused', IDLE + CLOCK_DELAY);
  expect(paused.idle_deadline_at).toEqual(idle.idle_deadline_at);
  expect(paused.status_changed_at.getTime()).toBeGreaterThanOrEqual(idle.idle_deadline_at.getTime());
  expect(paused.status_changed_at.getTime()).toBeLessThan(
    plusSeconds(idle.idle_deadline_at, CLOCK_DELAY).getTime(),
  );
  expect((await localMachines()).get(paused.machine_key)).toBe('paused');

  // A new message wakes the same machine, with what the harness kept on it.
  const recall = await conversation.send('/recall colour');
  expect(await conversation.answer(recall)).toBe('teal');
  const resumed = await conversation.machine();
  expect(resumed).toMatchObject({
    id: paused.id,
    generation: 1,
    status: 'running',
    harness_session_ref: paused.harness_session_ref,
    lifetime_deadline_at: paused.lifetime_deadline_at,
  });

  // Longer than the idle timeout, by more than the clock may be late.
  const seconds = IDLE + 8;
  const busy = await conversation.send(`/slow ${String(seconds)}`);
  await conversation.answer(busy, seconds + PROMPT);
  expect((await turnRow(busy)).generation).toBe(1);
  const statuses = conversation.stream.all('machine.status').map(({ machine }) => machine.status);
  expect(statuses.slice(statuses.indexOf('running'))).toEqual([
    'running',
    'pausing',
    'paused',
    'resuming',
    'running',
  ]);
  expect(await machinesOf(conversation.id)).toHaveLength(1);
});
