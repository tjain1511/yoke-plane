import { ProviderProfileDetail, Session } from '@yoke/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { DESTROY_DELAY, START, until } from '../support/settings.ts';
import { localMachines, machinesOf, turnRow } from '../support/stack.ts';

const PROFILES = `${ORG}/provider-profiles`;
let admin: Browser;
let member: Browser;
/** A second profile of the local provider, as an administrator makes one. */
let second: ProviderProfileDetail;
beforeAll(async () => {
  [admin, member] = await Promise.all([Browser.signIn('admin'), Browser.signIn('member')]);
  const input = { kind: 'local', name: 'second', config: {} };
  const { id } = await admin.post(PROFILES, ProviderProfileDetail, input);
  await admin.post(`${PROFILES}/${id}/validate`, ProviderProfileDetail, { version: 1 });
  second = await admin.post(`${PROFILES}/${id}/enable`, ProviderProfileDetail, { version: 1 });
});
afterAll(() => admin.post(`${PROFILES}/${second.id}/disable`, ProviderProfileDetail));

it('moves a session to another provider profile, with its conversation only (M9-03)', async () => {
  const conversation = await Conversation.start(member, '/remember colour=teal');
  await conversation.answer(await conversation.firstTurn());
  expect(await conversation.ask('/remember animal=heron')).toBe('Remembered animal');
  const old = await conversation.machine();
  const before = (await conversation.session()).provider;
  expect(before?.name).toBe('local');

  const path = `${conversation.path}/move`;
  const input = { providerProfileId: second.id };
  const slow = await conversation.send('/slow 3');
  expect(await member.refusal(path, post(input))).toBe('409 session_busy');
  await conversation.answer(slow);

  const moved = await member.post(path, Session, input);
  expect(moved).toMatchObject({ provider: { id: second.id, name: 'second' }, status: 'open' });
  expect(await conversation.stream.next('session.moved', START)).toMatchObject({
    from: before,
    to: { id: second.id, kind: 'local', name: 'second' },
  });
  await conversation.machineToBe('destroyed', DESTROY_DELAY);
  expect((await localMachines()).has(old.machine_key)).toBe(false);
  // Nothing was started for it yet.
  expect(await machinesOf(conversation.id)).toHaveLength(1);

  const third = await conversation.send('/recall colour');
  expect(await conversation.answer(third)).toBe('teal');
  expect((await turnRow(third)).generation).toBe(2);
  expect(await conversation.ask('/recall animal')).toBe('heron');
  const machines = await machinesOf(conversation.id);
  expect(machines).toMatchObject([
    { id: old.id, status: 'destroyed' },
    { generation: 2, status: 'running' },
  ]);
  expect(machines[1]?.harness_session_ref).not.toBe(old.harness_session_ref);
  await until('only the new machine to exist', DESTROY_DELAY, async () => {
    const keys = [...(await localMachines()).keys()].filter((key) => key.startsWith(conversation.id));
    return keys.length === 1 && keys[0] === machines[1]?.machine_key;
  });

  // Sessions refer to the profile, so they have its new name. What was moved keeps the name of then.
  const patch = (name: string) => ({ ...post({ name }), method: 'PATCH' });
  expect(await admin.refusal(`${PROFILES}/${second.id}`, patch('local'))).toBe('409 conflict');
  expect(await member.refusal(`${PROFILES}/${second.id}`, patch('mine'))).toBe('403 forbidden');
  expect(await admin.refusal(`${PROFILES}/${second.id}`, patch('second-renamed'))).toBe('ok');
  expect((await conversation.session()).provider).toEqual({
    id: second.id,
    kind: 'local',
    name: 'second-renamed',
    canPause: true,
  });
});
