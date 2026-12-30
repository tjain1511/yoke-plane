import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  AccountPoolView,
  CreatedEventSubscription,
  CreatedWebhookEndpoint,
  type HarnessKind,
  Message,
  page,
  PostMessageAccepted,
  Project,
  Session,
  WebhookAccepted,
  WebhookDeliveryView,
} from '@yoke/contracts';
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { Browser } from '../support/browser.ts';
import { ORG } from '../support/conversation.ts';
import { API, errorCode, Program, receivedEvents, receiverUrl, sendWebhook } from '../support/programs.ts';
import { START, until } from '../support/settings.ts';
import { machinesOf, query, turnRow } from '../support/stack.ts';

// Repeated and duplicate requests, webhooks and account pools.

let admin: Browser;
let projectId: string;
beforeAll(async () => {
  admin = await Browser.signIn('admin');
  const [project] = (await admin.get(`${ORG}/projects`, page(Project))).items;
  projectId = project?.id ?? '';
});

const SCOPES = [
  'project.read',
  'session.create',
  'session.read_own',
  'session.message',
  'session.end',
  'approval.answer',
] as const;

const turnToEnd = (turnId: string) =>
  until('the turn to end', START, async () => {
    const turn = await turnRow(turnId);
    return ['completed', 'failed', 'interrupted', 'cancelled'].includes(turn.status) && turn;
  });
const endLater = (sessionId: string) => {
  onTestFinished(async () => {
    await admin.call(`${ORG}/sessions/${sessionId}/end`, { method: 'POST' });
  });
};

async function webhook(extra: object = {}): Promise<CreatedWebhookEndpoint> {
  const hook = await admin.post(`${ORG}/webhooks`, CreatedWebhookEndpoint, {
    name: 'e2e',
    projectId,
    harness: 'fake' satisfies HarnessKind,
    promptTemplate: 'Issue {{issue.number}}: {{issue.title}}',
    ...extra,
  });
  onTestFinished(async () => {
    await admin.call(`${ORG}/webhooks/${hook.id}`, { method: 'DELETE' });
  });
  return hook;
}
const sessionsWith = (text: string) =>
  query<{ session_id: string }>("select session_id from messages where role = 'user' and body = $1", [text]);

describe('the public API', () => {
  it('lets a service token run a conversation (R25)', async () => {
    const program = await Program.withServiceToken(admin, [...SCOPES]);
    const key = randomUUID();
    const create = () =>
      program.ask(
        Session,
        `${ORG}/sessions`,
        'POST',
        { projectId, harness: 'fake', firstMessage: 'over the API' },
        key,
      );
    const [session, again] = await Promise.all([create(), create()]);
    expect(again.id).toBe(session.id);

    const { items } = await program.ask(page(Message), `${ORG}/sessions/${session.id}/messages`);
    expect((await turnToEnd(items[0]?.turnId ?? '')).status).toBe('completed');
    const { turnId } = await program.ask(
      PostMessageAccepted,
      `${ORG}/sessions/${session.id}/messages`,
      'POST',
      { body: 'and more' },
    );
    await turnToEnd(turnId);
    const all = await program.ask(page(Message), `${ORG}/sessions/${session.id}/messages`);
    expect(all.items.filter(({ role }) => role === 'assistant').map(({ body }) => body)).toEqual([
      'Echo: over the API',
      'Echo: and more',
    ]);
    expect(await machinesOf(session.id)).toHaveLength(1);
    expect((await program.fetch(`${ORG}/audit`)).status).toBe(403);
    expect((await program.fetch('/orgs/globex/sessions')).status).toBe(404);

    const ended = await program.ask(Session, `${ORG}/sessions/${session.id}/end`, 'POST');
    expect(ended.status).toBe('archived');
  });

  it('describes itself', async () => {
    const response = await fetch(`${API}/api/v1/openapi.json`);
    expect(await response.json()).toMatchObject({ openapi: '3.1.0' });
  });
});

describe('webhooks', () => {
  it('start one session for a delivery that comes twice at once and again later (R26)', async () => {
    const hook = await webhook();
    const title = `twice ${randomUUID()}`;
    const payload = { issue: { number: 1, title } };
    const deliveryId = randomUUID();
    const send = () => sendWebhook(hook, payload, { deliveryId });
    const [first, second] = await Promise.all([send(), send()]);
    expect([first.status, second.status]).toEqual([202, 202]);
    expect(second.body).toEqual(first.body);
    const { sessionId, turnId } = WebhookAccepted.parse(first.body);
    endLater(sessionId);

    expect((await turnToEnd(turnId)).status).toBe('completed');
    const late = await send();
    expect(late).toEqual({ status: 202, duplicate: true, body: first.body });

    expect(await sessionsWith(`Issue 1: ${title}`)).toEqual([{ session_id: sessionId }]);
    expect(await machinesOf(sessionId)).toHaveLength(1);
    const { items } = await admin.get(`${ORG}/webhooks/${hook.id}/deliveries`, page(WebhookDeliveryView));
    expect(items).toMatchObject([{ status: 'accepted', attempts: 1, duplicates: 2, sessionId, turnId }]);
  });

  it('provision nothing without a right signature (R26)', async () => {
    const hook = await webhook();
    const title = `unsigned ${randomUUID()}`;
    const payload = { issue: { number: 1, title } };
    const old = Date.now() - 301_000;
    const answers = [
      await sendWebhook({ ...hook, secret: 'synthetic-wrong-secret' }, payload),
      await sendWebhook(hook, payload, { signedAt: old }),
    ];
    const unsigned = await fetch(`${API}${hook.path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect([...answers.map(({ status }) => status), unsigned.status]).toEqual([401, 401, 401]);
    expect(await sessionsWith(`Issue 1: ${title}`)).toEqual([]);
  });

  it('are refused when their account pool is empty, with no session and no machine (R25)', async () => {
    const pool = await admin.post(`${ORG}/harness-account-pools`, AccountPoolView, {
      name: `Empty ${randomUUID()}`,
      harness: 'fake',
      accountIds: [],
    });
    const hook = await webhook({ harnessAccountPoolId: pool.id });
    const title = `no account ${randomUUID()}`;
    const sent = await sendWebhook(hook, { issue: { number: 1, title } });
    expect([sent.status, errorCode(sent.body)]).toEqual([429, 'account_pool_exhausted']);
    expect(await sessionsWith(`Issue 1: ${title}`)).toEqual([]);
  });

  it('continue the session of the same conversation', async () => {
    const hook = await webhook({
      mode: 'message_to_session_by_key',
      conversationKeyPath: 'issue.number',
    });
    const send = async (title: string) =>
      WebhookAccepted.parse((await sendWebhook(hook, { issue: { number: 5, title } })).body);
    const first = await send('one');
    endLater(first.sessionId);
    const second = await send('two');
    expect(second.sessionId).toBe(first.sessionId);
    expect((await turnToEnd(second.turnId)).status).toBe('completed');
    expect(await machinesOf(first.sessionId)).toHaveLength(1);
  });
});

describe('events for other systems', () => {
  it('arrive signed, and again under the same ID when the receiver failed', async () => {
    const path = `/flaky/${randomUUID()}`;
    // Its own project: the receiver fails once for every event, and those of all the tests that run at
    // the same time would be failures enough to disable the subscription.
    const project = await admin.post(`${ORG}/projects`, Project, {
      slug: `events-${randomUUID().slice(0, 8)}`,
      name: 'Events',
    });
    const subscription = await admin.post(`${ORG}/subscriptions`, CreatedEventSubscription, {
      name: 'e2e',
      url: receiverUrl(path),
      projectId: project.id,
      eventTypes: ['session.created', 'turn.completed', 'session.ended'],
      includeContent: true,
    });
    onTestFinished(async () => {
      await admin.call(`${ORG}/subscriptions/${subscription.id}`, { method: 'DELETE' });
    });
    const program = await Program.withServiceToken(admin, [...SCOPES]);
    const { id: sessionId } = await program.ask(Session, `${ORG}/sessions`, 'POST', {
      projectId: project.id,
      harness: 'fake',
      firstMessage: 'tell the others',
    });
    const ours = () => receivedEvents(path, subscription.secret);
    const delivered = (type: string) =>
      until(`${type} to be delivered`, START + 30, async () =>
        (await ours()).find(({ event, status }) => event.type === type && status === 204),
      );
    const { event } = await delivered('turn.completed');
    expect(event.data.turn).toMatchObject({ status: 'completed', text: 'Echo: tell the others' });
    const attempts = (await ours()).filter((one) => one.event.id === event.id);
    expect(attempts.map(({ status }) => status)).toEqual([503, 204]);
    await delivered('session.created');
    await program.fetch(`${ORG}/sessions/${sessionId}/end`, 'POST');
    expect((await delivered('session.ended')).event.data.session.status).toBe('archived');
  });
});

describe('the MCP endpoint for managing sessions', () => {
  it('runs a conversation from start to end', async () => {
    const { token } = await Program.withServiceToken(admin, [...SCOPES]);
    const client = new Client({ name: 'e2e', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${API}/mcp/v1/manage`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    onTestFinished(() => client.close());
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 100_000 });
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
      return result.structuredContent as Record<string, unknown>;
    };
    const choice = { projectId, harness: 'fake', permissionMode: 'ask' };
    const input = { ...choice, idempotencyKey: randomUUID() };
    const { id: sessionId } = await call('create_session', input);
    expect((await call('create_session', input))['id']).toBe(sessionId);
    const answered = await call('send_message', { sessionId, body: 'over MCP' });
    expect(answered).toMatchObject({ status: 'completed', answer: 'Echo: over MCP' });

    const asked = await call('send_message', { sessionId, body: '/tool github write {"a":1}' });
    expect(asked['status']).toBe('awaiting_approval');
    const [approval] = asked['pendingApprovals'] as { id: string }[];
    await call('answer_approval', { sessionId, approvalId: approval?.id, decision: 'allow' });
    expect((await turnToEnd(String(asked['turnId']))).status).toBe('completed');
    expect((await call('end_session', { sessionId }))['status']).toBe('archived');
  });
});
