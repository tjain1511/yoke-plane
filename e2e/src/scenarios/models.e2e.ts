import { AuditEntry, page } from '@yoke/contracts';
import { beforeAll, expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { PROMPT } from '../support/settings.ts';

const CREATE_ISSUE = '/tool github create_issue {"title":"x"}';

let member: Browser;
beforeAll(async () => {
  member = await Browser.signIn('member');
});

const change = (conversation: Conversation, body: object) =>
  member.refusal(conversation.path, { method: 'PATCH', body });

it('answers with another model from the next turn on, in the same conversation', async () => {
  const conversation = await Conversation.start(member, '/remember colour=teal\n/model');
  const { stream } = conversation;
  const first = await conversation.firstTurn();
  expect(await conversation.answer(first)).toContain('Model: default, effort: default');
  const machine = await conversation.machine();

  // A turn that already runs keeps its model.
  const running = await conversation.send('/slow 2\n/model');
  await stream.next('message.delta', PROMPT, ({ turnId }) => turnId === running);
  const chosen = { model: 'fake-deep', reasoningEffort: 'max' } as const;
  expect(await change(conversation, chosen)).toBe('ok');
  expect(await conversation.answer(running)).toContain('Model: default, effort: default');

  const next = await conversation.send('/model');
  expect(await conversation.answer(next)).toBe('Model: fake-deep, effort: max');
  expect(await conversation.ask('/recall colour')).toBe('teal');
  expect(await conversation.machine()).toMatchObject({ id: machine.id, generation: 1 });

  // Also with a message, and for what follows it.
  const quick = { model: 'fake-fast', reasoningEffort: null };
  await conversation.answer(await conversation.send('hello', quick));
  expect(await conversation.ask('/model')).toBe('Model: fake-fast, effort: default');

  const previous = { model: null, reasoningEffort: null };
  expect(stream.all('session.model_changed')).toMatchObject([
    { ...chosen, previous, reason: 'user' },
    { ...quick, previous: chosen, reason: 'user' },
  ]);
  const started = stream.all('turn.started').find(({ turnId }) => turnId === next);
  expect(started).toMatchObject(chosen);

  expect(await change(conversation, { model: 'fake-fast', reasoningEffort: 'max' })).toBe(
    '422 model_not_available',
  );
  const admin = await Browser.signIn('admin');
  const { items } = await admin.get(`${ORG}/audit?limit=100`, page(AuditEntry));
  expect(items).toContainEqual(
    expect.objectContaining({ action: 'session.model', targetId: conversation.id, outcome: 'ok' }),
  );
});

it('asks, runs unasked, or only reads, as the permission mode says', async () => {
  const conversation = await Conversation.start(member, CREATE_ISSUE, { permissionMode: 'ask' });
  const { stream } = conversation;
  const asking = await conversation.firstTurn();
  const question = await conversation.approval(asking);
  // Too late for the open question, which stays with the user.
  expect(await change(conversation, { permissionMode: 'auto' })).toBe('ok');
  const auto = await conversation.send(CREATE_ISSUE);
  expect(stream.all('approval.resolved')).toEqual([]);
  expect(await conversation.decide(question, 'allow')).toBe('ok');
  await conversation.answer(asking);

  await conversation.answer(auto);
  const planned = await conversation.send(`/mode\n${CREATE_ISSUE}\n/tool github read_issue`, {
    permissionMode: 'plan',
  });
  expect(await conversation.turnEnd(planned)).toMatchObject({ denied: ['github/create_issue'] });

  const outcomes = (turnId: string) =>
    stream.all('tool.completed').flatMap((event) => (event.turnId === turnId ? [event.ok] : []));
  expect([asking, auto, planned].map(outcomes)).toEqual([[true], [true], [false, true]]);
  expect(stream.all('approval.required').map(({ turnId }) => turnId)).toEqual([asking]);
  expect(stream.all('session.mode_changed')).toMatchObject([
    { permissionMode: 'auto', previous: 'ask', reason: 'user' },
    { permissionMode: 'plan', previous: 'auto', reason: 'user' },
  ]);
});

it('starts in the auto mode, where nobody is asked', async () => {
  const conversation = await Conversation.start(member, `${CREATE_ISSUE}\n/mode`);
  expect(await conversation.answer(await conversation.firstTurn())).toBe('Mode: auto');
  expect(conversation.stream.all('approval.required')).toEqual([]);
});
