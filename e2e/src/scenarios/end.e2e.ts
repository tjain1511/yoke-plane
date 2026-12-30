import { AuditEntry, page, Session } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { DESTROY_DELAY, SECRET, START } from '../support/settings.ts';
import { localMachines, machinesOf, tablesContaining, turnRow } from '../support/stack.ts';

it('ends a session for good, until it is reopened (R24)', async () => {
  const member = await Browser.signIn('member');
  const conversation = await Conversation.start(member, 'hello');
  await conversation.answer(await conversation.firstTurn());
  const active = await conversation.send('/slow 60');
  await conversation.stream.next('message.delta', START, ({ turnId }) => turnId === active);

  expect((await conversation.end()).status).toBe('archived');
  const gone = await conversation.machineToBe('destroyed', DESTROY_DELAY);
  expect([...(await localMachines()).keys()]).not.toContain(gone.machine_key);
  const interrupted = { type: 'turn.interrupted', reason: 'user_ended' };
  expect(await conversation.turnEnd(active)).toMatchObject(interrupted);
  expect(await turnRow(active)).toMatchObject({ status: 'interrupted' });
  expect((await conversation.session()).status).toBe('archived');
  const message = () => post({ body: 'one more thing' });
  expect(await member.refusal(`${conversation.path}/messages`, message())).toBe('409 session_closed');

  const reopen = { method: 'PATCH', body: { status: 'open' } };
  expect(Session.parse((await member.call(conversation.path, reopen)).body).status).toBe('open');
  expect(await conversation.ask('one more thing')).toBe('Echo: one more thing');
  expect(await machinesOf(conversation.id)).toMatchObject([
    { generation: 1, status: 'destroyed' },
    { generation: 2, status: 'running' },
  ]);
});

it('leaves a trail of who did what, without secrets (R21, R24)', async () => {
  const [admin, member] = await Promise.all([Browser.signIn('admin'), Browser.signIn('member')]);
  const conversation = await Conversation.start(member, '/tool github create_issue', {
    permissionMode: 'ask',
  });
  const turnId = await conversation.firstTurn();
  const question = await conversation.approval(turnId);
  expect(await conversation.decide(question, 'allow')).toBe('ok');
  await conversation.answer(turnId);
  await conversation.end();
  const machine = await conversation.machineToBe('destroyed', DESTROY_DELAY);

  const entries: AuditEntry[] = [];
  for (let cursor: string | null = ''; cursor !== null;) {
    const next: string = cursor === '' ? '' : `&cursor=${cursor}`;
    const { items, nextCursor } = await admin.get(`${ORG}/audit?limit=100${next}`, page(AuditEntry));
    entries.push(...items);
    cursor = nextCursor;
  }
  const byMember = (action: string, targetId: string) =>
    expect.objectContaining({ action, targetId, actorUserId: member.me.user.id, outcome: 'ok' }) as unknown;
  const onMachine = (action: string, actorKind: string) =>
    expect.objectContaining({ action, targetId: machine.id, actorKind }) as unknown;
  expect(entries).toEqual(
    expect.arrayContaining([
      byMember('session.create', conversation.id),
      byMember('approval.answer', question.id),
      byMember('session.end', conversation.id),
      onMachine('machine.requested', 'system'),
      onMachine('runtime.connected', 'runtime'),
      onMachine('machine.destroy', 'system'),
      onMachine('machine.destroyed', 'system'),
    ]),
  );
  const signIns = entries.filter(({ action }) => action === 'auth.sign_in');
  for (const { me } of [admin, member]) {
    expect(signIns.some(({ actorUserId }) => actorUserId === me.user.id)).toBe(true);
  }

  const trail = JSON.stringify(entries);
  // As booleans, so that a failure does not print the value.
  for (const value of [SECRET, ...admin.credentials, ...member.credentials]) {
    expect(trail.includes(value)).toBe(false);
  }
  // The shape of every token the product issues.
  expect(/[A-Za-z0-9_-]{43}/.test(trail)).toBe(false);
});

it("passes a turn's secret to the harness and shows it nowhere (R21, R22)", async () => {
  const member = await Browser.signIn('member');
  const conversation = await Conversation.start(member, '/env E2E_SECRET');
  expect(await conversation.answer(await conversation.firstTurn())).toBe('set');
  expect(await conversation.ask('/env E2E_NOT_THERE')).toBe('unset');
  await conversation.session();
  await conversation.messages();

  const received = member.received.join('\n');
  expect(received).toContain('turn.completed');
  expect(received.includes(SECRET)).toBe(false);
  // Shows that the search itself works.
  expect(await tablesContaining('E2E_NOT_THERE')).toContain('messages');
  expect(await tablesContaining(SECRET)).toEqual([]);
});
