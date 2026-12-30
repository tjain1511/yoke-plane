import { randomUUID } from 'node:crypto';
import {
  CreatedWebhookEndpoint,
  type ErrorEnvelope,
  type Message,
  WebhookAccepted,
  WebhookDeliveryView,
  WebhookEndpointView,
} from '@yoke/contracts';
import { signBody, signGithubBody } from '@yoke/secrets';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';

const ORG = '/api/v1/orgs/acme';
const HOOKS = `${ORG}/webhooks`;
const SECRET = 'synthetic-webhook-secret-1';

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
beforeAll(async () => {
  api = await startTestApi({ env: { YOKE_ENABLED_HARNESSES: 'fake,claude-code' } });
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
});
beforeEach(async () => {
  await api.db.owner.updateTable('turns').set({ status: 'cancelled' }).execute();
});
afterAll(() => api.close());

const input = (extra: object = {}) => ({
  name: 'Issues',
  projectId: api.acme.projectId,
  harness: 'fake',
  promptTemplate: 'Look at issue {{issue.number}}: {{issue.title}}',
  secret: SECRET,
  ...extra,
});
async function endpoint(extra: object = {}, browser = admin): Promise<CreatedWebhookEndpoint> {
  const { status, body } = await browser.post(HOOKS, input(extra));
  expect(status, JSON.stringify(body)).toBe(201);
  return CreatedWebhookEndpoint.strict().parse(body);
}
const issue = (number = 7, title = 'It is broken') => JSON.stringify({ issue: { number, title } });

interface Sent {
  status: number;
  headers: Headers;
  body: WebhookAccepted & ErrorEnvelope;
}
async function post(path: string, body: string, headers: Record<string, string>): Promise<Sent> {
  const response = await fetch(`${api.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
  return {
    status: response.status,
    headers: response.headers,
    body: (await response.json()) as Sent['body'],
  };
}
const send = (
  { path }: { path: string },
  body: string,
  {
    id,
    secret = SECRET,
    at = api.clock.now(),
    headers = {},
  }: {
    id?: string;
    secret?: string;
    at?: Date;
    headers?: Record<string, string>;
  } = {},
) =>
  post(path, body, {
    'yoke-signature': signBody(secret, body, at),
    ...(id !== undefined && { 'yoke-delivery-id': id }),
    ...headers,
  });
const deliveries = async (endpointId: string) =>
  (await admin.get<{ items: WebhookDeliveryView[] }>(`${HOOKS}/${endpointId}/deliveries`)).body.items.map(
    (item) => WebhookDeliveryView.strict().parse(item),
  );
const messages = async (sessionId: string) =>
  (await admin.get<{ items: Message[] }>(`${ORG}/sessions/${sessionId}/messages`)).body.items.map(
    ({ body }) => body,
  );
/** Everything that one more session would add. */
async function rows() {
  const count = async (table: 'sessions' | 'turns') =>
    Number(
      (
        await api.db.owner
          .selectFrom(table)
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .executeTakeFirstOrThrow()
      ).n,
    );
  const jobs = await api.db.owner
    .selectFrom('jobs')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('kind', '=', 'turn.dispatch')
    .executeTakeFirstOrThrow();
  return { sessions: await count('sessions'), turns: await count('turns'), jobs: Number(jobs.n) };
}
const plus = (before: Awaited<ReturnType<typeof rows>>, n: number) => ({
  sessions: before.sessions + n,
  turns: before.turns + n,
  jobs: before.jobs + n,
});

/** Something to wait for, and what ends the wait. */
function gate(): [Promise<void>, () => void] {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return [
    opened,
    () => {
      open();
    },
  ];
}

describe('a signed delivery', () => {
  it('starts a session as the owner of the webhook, by the rules of the dashboard', async () => {
    const hook = await endpoint({ storePayloadExcerpt: true });
    const sent = await send(hook, issue(), { id: 'd-1' });
    expect(sent.status).toBe(202);
    const { deliveryId, sessionId, turnId } = WebhookAccepted.strict().parse(sent.body);
    expect(await messages(sessionId)).toEqual(['Look at issue 7: It is broken']);

    const session = await api.db.owner
      .selectFrom('sessions')
      .select('owner_user_id')
      .where('id', '=', sessionId)
      .executeTakeFirstOrThrow();
    expect(session.owner_user_id).toBe(api.acme.userId);
    const turn = await api.db.owner
      .selectFrom('turns')
      .select('trigger')
      .where('id', '=', turnId)
      .executeTakeFirstOrThrow();
    expect(turn.trigger).toBe('webhook');
    const entry = await api.db.owner
      .selectFrom('audit_log')
      .selectAll()
      .where('action', '=', 'session.create')
      .where('target_id', '=', sessionId)
      .executeTakeFirstOrThrow();
    expect(entry).toMatchObject({ actor_kind: 'webhook', actor_user_id: api.acme.userId });
    expect(entry.detail).toMatchObject({ webhookId: hook.id });

    const [delivery] = await deliveries(hook.id);
    expect(delivery).toMatchObject({
      id: deliveryId,
      externalId: 'd-1',
      status: 'accepted',
      sessionId,
      turnId,
      attempts: 1,
      duplicates: 0,
    });
    expect(delivery?.payloadExcerpt).toContain('It is broken');
  });

  it('is refused without a right signature, before anything else is looked at', async () => {
    const hook = await endpoint();
    const before = await rows();
    const body = issue();
    const now = api.clock.now();
    const shifted = (seconds: number) => new Date(now.getTime() + seconds * 1000);
    const attempts: [string, Promise<Sent>][] = [
      ['missing', post(hook.path, body, {})],
      ['malformed', post(hook.path, body, { 'yoke-signature': 'nonsense' })],
      ['wrong secret', send(hook, body, { secret: 'synthetic-webhook-secret-2' })],
      ['tampered', post(hook.path, issue(8), { 'yoke-signature': signBody(SECRET, body, now) })],
      ['too old', send(hook, body, { at: shifted(-301) })],
      ['from the future', send(hook, body, { at: shifted(301) })],
      ['github scheme', post(hook.path, body, { 'x-hub-signature-256': signGithubBody(SECRET, body) })],
      ['no JSON either', post(hook.path, 'no json', {})],
      ['no such webhook', send({ path: `/hooks/v1/${randomUUID()}` }, body)],
      ['no ID at all', send({ path: '/hooks/v1/x' }, body)],
    ];
    const answers = new Set<string>();
    for (const [name, attempt] of attempts) {
      const { status, body: answer } = await attempt;
      expect(status, name).toBe(401);
      answers.add(JSON.stringify(answer));
    }
    // Nobody can tell a webhook that exists from one that does not.
    expect(answers.size).toBe(1);
    expect(await rows()).toEqual(before);
    expect(await deliveries(hook.id)).toEqual([]);
    expect((await send(hook, body, { at: shifted(-299) })).status).toBe(202);
  });

  it('accepts both secrets while they are rotated, and then only the new one', async () => {
    const hook = await endpoint();
    const next = 'synthetic-webhook-secret-new';
    const rotated = await admin.post<CreatedWebhookEndpoint>(`${HOOKS}/${hook.id}/rotate-secret`, {
      secret: next,
      overlapSeconds: 600,
    });
    expect(rotated.body.previousSecretUntil).not.toBeNull();
    expect((await send(hook, issue(1))).status).toBe(202);
    expect((await send(hook, issue(2), { secret: next })).status).toBe(202);
    api.clock.advance(601);
    expect((await send(hook, issue(3))).status).toBe(401);
    expect((await send(hook, issue(4), { secret: next })).status).toBe(202);
    await admin.post(`${HOOKS}/${hook.id}/rotate-secret`, { secret: SECRET, overlapSeconds: 0 });
    expect((await send(hook, issue(5), { secret: next })).status).toBe(401);
    expect((await send(hook, issue(6))).status).toBe(202);
  });

  it('works the way GitHub sends it', async () => {
    const hook = await endpoint({ signatureScheme: 'github' });
    expect(hook.deliveryIdHeader.toLowerCase()).toBe('x-github-delivery');
    const github = (body: string, event: string, id: string = randomUUID()) =>
      post(hook.path, body, {
        'x-hub-signature-256': signGithubBody(SECRET, body),
        'x-github-event': event,
        'x-github-delivery': id,
      });
    const before = await rows();
    expect((await github('{"zen":"Keep it simple"}', 'ping')).status).toBe(200);
    expect(await rows()).toEqual(before);
    const id = randomUUID();
    const first = await github(issue(), 'issues', id);
    expect(first.status).toBe(202);
    expect((await github(issue(), 'issues', id)).body).toEqual(first.body);
    // The ID is not signed: somebody who recorded the request cannot run it again under another one.
    expect((await github(issue(), 'issues')).body).toEqual(first.body);
    expect(await rows()).toEqual(plus(before, 1));
  });
});

describe('a repeated delivery', () => {
  it('gets the same answer and starts nothing', async () => {
    const hook = await endpoint();
    const before = await rows();
    const first = await send(hook, issue(), { id: 'again' });
    expect(first.headers.get('yoke-duplicate')).toBeNull();
    const second = await send(hook, issue(), { id: 'again' });
    expect([second.status, second.body]).toEqual([first.status, first.body]);
    expect(second.headers.get('yoke-duplicate')).toBe('true');
    expect(await rows()).toEqual(plus(before, 1));
    expect(await deliveries(hook.id)).toMatchObject([{ attempts: 1, duplicates: 1 }]);
    // The same ID at another webhook is another delivery.
    const other = await send(await endpoint(), issue(), { id: 'again' });
    expect(other.body.sessionId).not.toBe(first.body.sessionId);
  });

  it('starts one session when all arrive at once', async () => {
    const hook = await endpoint();
    const before = await rows();
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => send(hook, issue(), { id: 'at-once' })),
    );
    expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([202]));
    expect(new Set(answers.map(({ body }) => JSON.stringify(body))).size).toBe(1);
    expect(await rows()).toEqual(plus(before, 1));
    expect(await deliveries(hook.id)).toMatchObject([{ status: 'accepted', attempts: 1, duplicates: 7 }]);
  });

  it('waits for the first one while that is in progress', async () => {
    const hook = await endpoint();
    const before = await rows();
    // Holds up the work, after the delivery was recorded and before it could be finished.
    const [held, release] = gate();
    const [ready, locked] = gate();
    const blocker = api.db.owner.transaction().execute(async (trx) => {
      await trx
        .selectFrom('memberships')
        .selectAll()
        .where('user_id', '=', api.acme.userId)
        .forUpdate()
        .execute();
      locked();
      await held;
    });
    await ready;
    const first = send(hook, issue(), { id: 'slow' });
    await expect.poll(() => deliveries(hook.id)).toMatchObject([{ status: 'processing' }]);
    const second = send(hook, issue(), { id: 'slow' });
    release();
    await blocker;
    expect((await second).body).toEqual((await first).body);
    expect(await rows()).toEqual(plus(before, 1));
  });

  it('is done now if the platform stopped after recording it', async () => {
    const hook = await endpoint();
    const first = await send(hook, issue(), { id: 'crash' });
    await api.db.owner
      .updateTable('webhook_deliveries')
      .set({ status: 'processing', session_id: null, turn_id: null, finished_at: null })
      .where('id', '=', first.body.deliveryId)
      .execute();
    const second = await send(hook, issue(), { id: 'crash' });
    expect(second.status).toBe(202);
    expect(second.body.deliveryId).toBe(first.body.deliveryId);
  });

  it('is known by its body when it has no ID, and an ID stays with its body', async () => {
    const hook = await endpoint();
    const first = await send(hook, issue(1));
    api.clock.advance(5);
    expect((await send(hook, issue(1))).body).toEqual(first.body);
    await send(hook, issue(2), { id: 'fixed' });
    const reused = await send(hook, issue(3), { id: 'fixed' });
    expect([reused.status, reused.body.error.code]).toEqual([409, 'idempotency_key_reused']);
  });
});

describe('one session for each conversation', () => {
  it('continues the session of the same key, and starts another when it has ended', async () => {
    const hook = await endpoint({
      mode: 'message_to_session_by_key',
      conversationKeyPath: 'issue.number',
    });
    const first = await send(hook, issue(1, 'one'));
    const more = await send(hook, issue(1, 'two'));
    const other = await send(hook, issue(2, 'three'));
    expect(more.body.sessionId).toBe(first.body.sessionId);
    expect(more.body.turnId).not.toBe(first.body.turnId);
    expect(other.body.sessionId).not.toBe(first.body.sessionId);
    expect(await messages(first.body.sessionId)).toEqual(['Look at issue 1: one', 'Look at issue 1: two']);
    await admin.post(`${ORG}/sessions/${first.body.sessionId}/end`);
    const later = await send(hook, issue(1, 'four'));
    expect(later.status).toBe(202);
    expect(later.body.sessionId).not.toBe(first.body.sessionId);
    expect((await send(hook, issue(1, 'five'))).body.sessionId).toBe(later.body.sessionId);
  });

  it('starts one session for different events of a new key at once', async () => {
    const hook = await endpoint({ mode: 'message_to_session_by_key', conversationKeyPath: 'issue.number' });
    const answers = await Promise.all(['a', 'b', 'c', 'd'].map((title) => send(hook, issue(1, title))));
    expect(answers.map(({ status }) => status)).toEqual([202, 202, 202, 202]);
    expect(new Set(answers.map(({ body }) => body.sessionId)).size).toBe(1);
    expect(new Set(answers.map(({ body }) => body.turnId)).size).toBe(4);
  });

  it('refuses a payload without the key', async () => {
    const hook = await endpoint({ mode: 'message_to_session_by_key', conversationKeyPath: 'issue.id' });
    const sent = await send(hook, issue());
    expect([sent.status, sent.body.error.code]).toEqual([422, 'validation_failed']);
  });
});

describe('refusals', () => {
  const setting = (key: string, change: object) =>
    admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes: [{ key, ...change }] });

  it('are recorded, and a sender who may try again gets through later', async () => {
    const hook = await endpoint();
    const before = await rows();
    const key = 'quota.maxConcurrentSessionsPerOrganization';
    expect((await setting(key, { value: 0 })).status).toBe(200);
    let refused: Sent;
    try {
      refused = await send(hook, issue(9, 'private words'), { id: 'quota' });
    } finally {
      await setting(key, { clear: true });
    }
    expect(refused.status).toBe(429);
    expect(refused.body.error).toMatchObject({ code: 'quota_exceeded', details: { retryable: true } });
    expect(JSON.stringify(refused.body)).not.toContain('private words');
    expect(await rows()).toEqual(before);
    expect(await deliveries(hook.id)).toMatchObject([
      { status: 'refused', sessionId: null, error: { code: 'quota_exceeded', retryable: true } },
    ]);
    const again = await send(hook, issue(9, 'private words'), { id: 'quota' });
    expect(again.status).toBe(202);
    expect(again.body.deliveryId).toBe(refused.body.error.details?.['deliveryId']);
    expect(await deliveries(hook.id)).toMatchObject([{ status: 'accepted', attempts: 2, error: null }]);
    expect((await api.audit()).some(({ action }) => action === 'webhook.refuse')).toBe(true);
  });

  it('tell a used up budget, which comes back, from a rule that forbids it', async () => {
    const hook = await endpoint();
    await setting('budget.monthlyMachineHours', { value: 0 });
    const budget = await send(hook, issue(1));
    await setting('budget.monthlyMachineHours', { clear: true });
    expect([budget.status, budget.body.error.code]).toEqual([429, 'budget_exceeded']);

    await setting('harness.enabled', { value: ['claude-code'] });
    const policy = await send(hook, issue(2));
    await setting('harness.enabled', { clear: true });
    // The sender was told that it is over, and hears the same again.
    const again = await send(hook, issue(2));
    expect([again.status, again.body]).toEqual([policy.status, policy.body]);
    expect(again.headers.get('yoke-duplicate')).toBe('true');
    // The other one could try again.
    expect((await send(hook, issue(1))).status).toBe(202);
    expect(policy.status).toBe(422);
    expect(policy.body.error).toMatchObject({
      code: 'harness_not_enabled',
      details: { retryable: false },
    });
  });

  it('come from an exhausted pool, without another account in its place', async () => {
    const account = await admin.post<{ id: string }>(`${ORG}/harness-accounts`, {
      harness: 'claude-code',
      mode: 'api_key',
      scope: 'personal',
      label: 'Own',
      credential: 'synthetic-pool-credential',
    });
    expect(account.status).toBe(201);
    const pool = await admin.post<{ id: string }>(`${ORG}/harness-account-pools`, {
      name: 'Empty',
      harness: 'claude-code',
      accountIds: [],
    });
    const none = { harness: 'claude-code' };
    // Not even its owner's own account is used without being named, and it cannot be named.
    expect((await admin.post(HOOKS, input(none))).body.error.code).toBe('harness_account_required');
    expect((await admin.post(HOOKS, input({ ...none, harnessAccountId: account.body.id }))).status).toBe(404);
    const hook = await endpoint({ ...none, harnessAccountPoolId: pool.body.id });
    const before = await rows();
    const sent = await send(hook, issue());
    expect([sent.status, sent.body.error.code]).toEqual([429, 'account_pool_exhausted']);
    expect(await rows()).toEqual(before);
  });

  it('follow when the owner may no longer create sessions', async () => {
    const hook = await endpoint();
    const setRole = (role: 'viewer' | 'admin') =>
      api.db.owner
        .updateTable('memberships')
        .set({ role })
        .where('user_id', '=', api.acme.userId)
        .where('organization_id', '=', api.acme.organizationId)
        .execute();
    await setRole('viewer');
    const sent = await send(hook, issue());
    await setRole('admin');
    expect([sent.status, sent.body.error.code]).toEqual([422, 'forbidden']);
  });

  it('do not repeat what was sent', async () => {
    const hook = await endpoint({ promptTemplate: '{{missing}}' });
    const answers = [
      await send(hook, issue(1, 'private words')),
      await send(hook, '{"private words": '),
      await send(hook, '"private words"'),
      await send(hook, issue(1, 'private words'), { id: 'x'.repeat(201) }),
    ];
    expect(answers.map(({ status }) => status)).toEqual([422, 400, 400, 400]);
    expect(JSON.stringify(answers.map(({ body }) => body))).not.toContain('private');
  });

  it('meet other content types, large bodies and too many requests', async () => {
    const hook = await endpoint({ rateLimitPerMinute: 3 });
    expect((await send(hook, issue(), { headers: { 'content-type': 'text/plain' } })).status).toBe(415);
    const large = JSON.stringify({ text: 'x'.repeat(1_048_577) });
    expect((await send(hook, large)).status).toBe(413);
    // Requests without a right signature do not use up the limit.
    for (let i = 0; i < 5; i++) await post(hook.path, issue(), {});
    const statuses: number[] = [];
    let last: Sent | undefined;
    for (let i = 0; i < 4; i++) statuses.push((last = await send(hook, issue(i))).status);
    expect(statuses).toEqual([202, 202, 202, 429]);
    expect(Number(last?.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});

describe('managing webhooks', () => {
  it('is for admins of the organization', async () => {
    const hook = await endpoint();
    expect((await member.get(HOOKS)).status).toBe(403);
    expect((await member.post(HOOKS, input())).status).toBe(403);
    expect((await member.get(`${HOOKS}/${hook.id}/deliveries`)).status).toBe(403);
    await api.db.owner
      .updateTable('memberships')
      .set({ role: 'admin' })
      .where('organization_id', '=', api.globex.organizationId)
      .where('user_id', '=', api.acme.userId)
      .execute();
    const elsewhere = '/api/v1/orgs/globex/webhooks';
    expect((await admin.get(`${elsewhere}/${hook.id}`)).status).toBe(404);
    expect((await admin.call('PATCH', `${elsewhere}/${hook.id}`, { enabled: false })).status).toBe(404);
    expect((await admin.post(elsewhere, input())).status).toBe(404);
  });

  it('shows the secret once', async () => {
    const hook = await endpoint({ secret: undefined });
    expect(hook.secret).toMatch(/^whsec_/);
    const view = await admin.get(`${HOOKS}/${hook.id}`);
    expect(WebhookEndpointView.strict().parse(view.body)).toMatchObject({ id: hook.id });
    expect(JSON.stringify(view.body)).not.toContain(hook.secret);
    expect(api.logs.join('')).not.toContain(hook.secret);
  });

  it('turns one off, changes it and removes it', async () => {
    const hook = await endpoint();
    const patch = (body: object) => admin.call('PATCH', `${HOOKS}/${hook.id}`, body);
    await patch({ enabled: false });
    expect((await send(hook, issue())).status).toBe(403);
    await patch({ enabled: true, promptTemplate: 'New: {{issue.title}}' });
    const sent = await send(hook, issue(3, 'text'));
    expect(await messages(sent.body.sessionId)).toEqual(['New: text']);
    expect((await patch({ mode: 'message_to_session_by_key' })).status).toBe(400);
    expect((await patch({ promptTemplate: '{{#each x}}' })).status).toBe(400);
    expect((await patch({ projectId: api.acme.projectId })).status).toBe(400);
    expect((await admin.call('DELETE', `${HOOKS}/${hook.id}`)).status).toBe(204);
    expect((await send(hook, issue(4))).status).toBe(401);
  });
});
