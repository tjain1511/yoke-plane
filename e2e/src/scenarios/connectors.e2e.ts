import { ConnectorDetail, ConnectorOAuthStart } from '@yoke/contracts';
import { beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { FIXTURE, setTokens, TOKENS } from '../support/marker.ts';
import { PROMPT, START } from '../support/settings.ts';
import { query } from '../support/stack.ts';

let admin: Browser;
let member: Browser;
let member2: Browser;
beforeAll(async () => {
  [admin, member, member2] = await Promise.all([
    Browser.signIn('admin'),
    Browser.signIn('member'),
    Browser.signIn('member2'),
  ]);
  await setTokens();
});

/** Sends an unsafe request that must succeed and returns the connector as the caller sees it. */
async function change(
  browser: Browser,
  method: string,
  path: string,
  body?: object,
): Promise<z.output<typeof ConnectorDetail>> {
  const answer = await browser.call(`${ORG}/connectors/${path}`, { method, body });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return ConnectorDetail.parse(answer.body);
}

const policy = (defaultEffect: 'allow' | 'ask') => ({ defaultEffect, allowReadOnly: false, locked: false });
/** A connector to the marker server, for which both members have added a credential of their own. */
async function register(name: string, defaultEffect: 'allow' | 'ask'): Promise<string> {
  const { id } = await admin.post(`${ORG}/connectors`, ConnectorDetail, {
    name,
    displayName: name,
    scope: 'organization',
    transport: 'http',
    url: `${FIXTURE}/mcp`,
    auth: 'bearer_token',
    policy: policy(defaultEffect),
  });
  await change(member, 'PUT', `${id}/credential`, { credential: TOKENS.member });
  await change(member2, 'PUT', `${id}/credential`, { credential: TOKENS.member2 });
  return id;
}
const whoami = (name: string, marker: string) => `/tool yoke ${name}__whoami_marker {"marker":"${marker}"}`;

/** How the tool call of a turn ended, once the turn is over. */
async function result(conversation: Conversation, turnId: string): Promise<string> {
  await conversation.answer(turnId);
  const { ok, text, error } = await conversation.stream.next(
    'tool.completed',
    PROMPT,
    (event) => event.turnId === turnId,
  );
  return ok ? (text ?? '') : `failed: ${error ?? ''}`;
}

describe('connectors (R8, R10 to R14)', () => {
  it('call an unknown server as each user, until one of them takes the credential back', async () => {
    const id = await register('people', 'allow');
    const refreshed = await change(member, 'POST', `${id}/refresh`);
    expect(refreshed.discovery).toMatchObject({ toolCount: 2, problem: null });
    expect(refreshed.tools.map(({ exposedName }) => exposedName)).toContain('people__whoami_marker');

    const [a, b] = await Promise.all([
      Conversation.start(member, whoami('people', 'a1'), [id]),
      Conversation.start(member2, whoami('people', 'b1'), [id]),
    ]);
    expect(await result(a, await a.firstTurn())).toBe('marker:member:a1');
    expect(await result(b, await b.firstTurn())).toBe('marker:member2:b1');
    // The harness reported each call, and nobody else did.
    expect(a.stream.all('tool.requested')).toMatchObject([
      { connector: 'yoke', tool: 'people__whoami_marker' },
    ]);
    expect(a.stream.all('approval.required')).toEqual([]);

    expect((await change(member, 'DELETE', `${id}/credential`)).needsCredential).toBe(true);
    expect(await result(a, await a.send(whoami('people', 'a2')))).toMatch(/^failed: .*no credential/);
    expect(await result(b, await b.send(whoami('people', 'b2')))).toBe('marker:member2:b2');
  });

  it('ask before a call when the policy says so', async () => {
    const id = await register('asking', 'ask');
    const conversation = await Conversation.start(member, whoami('asking', 'yes'), {
      ...{ connectorIds: [id], permissionMode: 'ask' },
    });
    const allowed = await conversation.firstTurn();
    const question = await conversation.approval(allowed);
    expect(question).toMatchObject({
      source: 'gateway',
      connector: 'asking',
      tool: 'whoami_marker',
      arguments: { marker: 'yes' },
    });
    expect(await conversation.decide(question, 'allow', admin)).toBe('403 forbidden');
    expect(await conversation.decide(question, 'allow')).toBe('ok');
    expect(await result(conversation, allowed)).toBe('marker:member:yes');

    const declined = await conversation.send(whoami('asking', 'no'));
    expect(await conversation.decide(await conversation.approval(declined), 'deny')).toBe('ok');
    expect(await result(conversation, declined)).toBe('failed: The user declined this tool call.');
    // One question for each call, not a second one from the harness.
    expect(conversation.stream.all('approval.required')).toHaveLength(2);
  });

  it('ask in the auto mode too, until the person says for how long not to', async () => {
    const { id } = await member.post(`${ORG}/connectors`, ConnectorDetail, {
      ...{ name: 'own', displayName: 'Own', scope: 'personal', transport: 'http', url: `${FIXTURE}/mcp` },
      ...{ auth: 'bearer_token', policy: policy('ask') },
    });
    await change(member, 'PUT', `${id}/credential`, { credential: TOKENS.member });
    const auto = { connectorIds: [id], permissionMode: 'auto' as const };
    const conversation = await Conversation.start(member, whoami('own', 'a1'), auto);
    const first = await conversation.firstTurn();
    const question = await conversation.approval(first);
    expect(question).toMatchObject({ source: 'gateway', connector: 'own', rememberable: true });
    expect(await conversation.decide(question, 'allow', member, 'session')).toBe('ok');
    expect(await result(conversation, first)).toBe('marker:member:a1');
    expect(await result(conversation, await conversation.send(whoami('own', 'a2')))).toBe('marker:member:a2');
    expect(conversation.stream.all('approval.required')).toHaveLength(1);

    const other = await Conversation.start(member, whoami('own', 'b1'), auto);
    const turnId = await other.firstTurn();
    expect(await other.decide(await other.approval(turnId), 'allow', member, 'always')).toBe('ok');
    expect(await result(other, turnId)).toBe('marker:member:b1');
    const last = await Conversation.start(member, whoami('own', 'c1'), auto);
    expect(await result(last, await last.firstTurn())).toBe('marker:member:c1');
    expect(last.stream.all('approval.required')).toEqual([]);
  });

  it('refuse a tool that an admin locked, whatever the user prefers', async () => {
    const id = await register('locked', 'allow');
    const rule = { tool: 'whoami_marker' };
    await change(admin, 'PUT', `${id}/tool-rules`, {
      ...rule,
      level: 'connector',
      effect: 'deny',
      locked: true,
    });
    await change(member, 'PUT', `${id}/tool-rules`, { ...rule, level: 'user', effect: 'allow' });
    const conversation = await Conversation.start(member, whoami('locked', 'x'), [id]);
    const turnId = await conversation.firstTurn();
    expect(await conversation.stream.next('connector.denied', START)).toMatchObject({
      turnId,
      connector: 'locked',
      tool: 'whoami_marker',
      reason: 'the policy does not allow this tool',
    });
    expect(await result(conversation, turnId)).toMatch(/^failed: .*the policy does not allow/);
    const audit = await query(
      `select 1 from audit_log where action = 'connector.denied' and outcome = 'denied' and target_id = $1`,
      [conversation.id],
    );
    expect(audit).toHaveLength(1);
  });

  it('can be added to a session that is already running', async () => {
    const id = await register('late', 'allow');
    const conversation = await Conversation.start(member, 'hello');
    await conversation.answer(await conversation.firstTurn());
    const { status } = await conversation.browser.call(`${conversation.path}/connectors`, {
      method: 'PUT',
      body: { connectorIds: [id] },
    });
    expect(status).toBe(200);
    expect(await result(conversation, await conversation.send(whoami('late', 'now')))).toBe(
      'marker:member:now',
    );
    expect((await conversation.machine()).generation).toBe(1);
  });

  it('are signed in to by each user, and renew an ended token without anybody noticing', async () => {
    const { id } = await admin.post(`${ORG}/connectors`, ConnectorDetail, {
      name: 'signed-in',
      displayName: 'Signed in',
      scope: 'organization',
      transport: 'http',
      url: 'http://oauth-mcp:8719/mcp',
      auth: 'oauth',
      policy: policy('allow'),
    });
    const signIn = async (browser: Browser, login: string) => {
      const { status, body } = await browser.call(`${ORG}/connectors/${id}/oauth/start`, { method: 'POST' });
      expect(status, JSON.stringify(body)).toBe(200);
      const { authorizationUrl } = ConnectorOAuthStart.parse(body);
      expect(await browser.leaveAndComeBack(`${authorizationUrl}&login=${login}`)).toBe(
        `/o/acme/settings/connectors/${id}?signIn=success`,
      );
    };
    await Promise.all([signIn(member, 'ada'), signIn(member2, 'bob')]);
    const [a, b] = await Promise.all([
      Conversation.start(member, whoami('signed-in', 'a1'), [id]),
      Conversation.start(member2, whoami('signed-in', 'b1'), [id]),
    ]);
    expect(await result(a, await a.firstTurn())).toBe('ada:a1');
    expect(await result(b, await b.firstTurn())).toBe('bob:b1');

    const control = 'http://oauth-mcp:8720';
    await fetch(`${control}/expire`);
    expect(await result(a, await a.send(whoami('signed-in', 'a2')))).toBe('ada:a2');
    expect((await change(member, 'DELETE', `${id}/credential`)).oauth?.status).toBe('signed_out');
    expect(await (await fetch(control)).json()).toMatchObject({
      counts: { refreshes: 1, reuses: 0 },
      signIns: ['bob'],
    });
    expect(await result(a, await a.send(whoami('signed-in', 'a3')))).toMatch(/^failed: .*not signed in/);
  });
});
