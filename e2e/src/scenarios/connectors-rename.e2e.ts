import { ConnectorDetail, page, SessionConnectorView } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { FIXTURE, setTokens, TOKENS } from '../support/marker.ts';
import { join } from '../support/people.ts';
import { PROMPT } from '../support/settings.ts';

it('renames a connector while a call of it waits for an answer', async () => {
  const admin = await Browser.signIn('admin');
  const [person] = await Promise.all([join(admin, 'connectors'), setTokens()]);
  const created = await admin.post(`${ORG}/connectors`, ConnectorDetail, {
    ...{ name: 'renamed', displayName: 'Before', scope: 'organization', transport: 'http' },
    ...{ url: `${FIXTURE}/mcp`, auth: 'bearer_token' },
    policy: { defaultEffect: 'ask', allowReadOnly: false, locked: false },
  });
  const path = `${ORG}/connectors/${created.id}`;
  const put = async (browser: Browser, what: string, body: object) => {
    expect(await browser.refusal(`${path}/${what}`, { method: 'PUT', body })).toBe('ok');
  };
  await put(person, 'credential', { credential: TOKENS.member });
  await put(admin, 'tool-rules', { tool: 'echo_marker', level: 'connector', effect: 'deny', locked: true });

  const call = (tool: string) => `/tool yoke renamed__${tool} {"marker":"mine"}`;
  const start = { connectorIds: [created.id], permissionMode: 'ask' as const };
  const conversation = await Conversation.start(person, call('whoami_marker'), start);
  const waiting = await conversation.firstTurn();
  const question = await conversation.approval(waiting);

  const rename = { method: 'PATCH', body: { displayName: 'After' } };
  expect(await person.refusal(path, rename)).toBe('403 forbidden');
  expect(await admin.refusal(path, rename)).toBe('ok');
  const { items } = await person.get(`${conversation.path}/connectors`, page(SessionConnectorView));
  expect(items).toMatchObject([{ id: created.id, name: 'renamed', displayName: 'After' }]);

  // The question that was open is still the same one, and the answer reaches the call.
  expect(await conversation.decide(question, 'allow')).toBe('ok');
  const ended = async (turnId: string) => {
    await conversation.answer(turnId);
    return conversation.stream.next('tool.completed', PROMPT, (event) => event.turnId === turnId);
  };
  expect(await ended(waiting)).toMatchObject({ ok: true, text: 'marker:member:mine' });
  // So are the rules, and the name that the agent calls it by.
  const refused = await ended(await conversation.send(call('echo_marker')));
  expect(refused.ok).toBe(false);
  expect(refused.error).toContain('the policy does not allow');
  expect(conversation.stream.all('approval.required')).toHaveLength(1);
});
