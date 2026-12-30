import {
  CreatedEventSubscription,
  type ErrorEnvelope,
  EventDeliveryView,
  EventSubscriptionView,
  PublicEvent,
  type PublicEventType,
  type Session,
} from '@yoke/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, startRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const PATH = `${ORG}/subscriptions`;

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
const cleanups: (() => unknown)[] = [];
beforeAll(async () => {
  api = await startTestApi({ env: { YOKE_ALLOW_PRIVATE_CONNECTORS: 'false' } });
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await api.db.owner.updateTable('event_subscriptions').set({ removed_at: new Date() }).execute();
});
afterAll(() => api.close());

const ALL: PublicEventType[] = [
  'session.created',
  'session.ended',
  'turn.completed',
  'turn.failed',
  'turn.interrupted',
  'approval.required',
  'machine.status',
];
const input = (extra: object = {}) => ({
  name: 'Receiver',
  url: 'https://receiver.example.test/in',
  eventTypes: ALL,
  ...extra,
});
async function subscribe(extra: object = {}): Promise<CreatedEventSubscription> {
  const { status, body } = await admin.post(PATH, input(extra));
  expect(status, JSON.stringify(body)).toBe(201);
  return CreatedEventSubscription.strict().parse(body);
}
const events = async (subscriptionId: string) =>
  (
    await api.db.owner
      .selectFrom('event_deliveries')
      .select('body')
      .where('subscription_id', '=', subscriptionId)
      .orderBy('id')
      .execute()
  ).map(({ body }) => PublicEvent.parse(JSON.parse(body)));
const deliveries = async (subscriptionId: string) =>
  (await admin.get<{ items: EventDeliveryView[] }>(`${PATH}/${subscriptionId}/deliveries`)).body.items.map(
    (item) => EventDeliveryView.strict().parse(item),
  );

/** Runs a session with this first message until its turn has ended. */
async function run(firstMessage: string, extra: object = {}): Promise<Session> {
  const session = await api.createSession(member, { firstMessage, ...extra });
  const { token } = await bootMachine(api, session.id);
  const runtime = await startRuntime(api, token);
  cleanups.push(runtime.stop);
  await until(async () => {
    const turn = await api.db.owner
      .selectFrom('turns')
      .select('status')
      .where('session_id', '=', session.id)
      .executeTakeFirstOrThrow();
    return ['completed', 'failed'].includes(turn.status);
  }, 'the turn to end');
  return session;
}

describe('event subscriptions', () => {
  it('queue what happens, in the order it happened, and content only when asked for', async () => {
    const plain = await subscribe();
    const full = await subscribe({ includeContent: true });
    const session = await run('private words');
    await member.post(`${ORG}/sessions/${session.id}/end`);
    const seen = await events(plain.id);
    const types = seen.map(({ type }) => type).filter((type) => type !== 'machine.status');
    expect(types).toEqual(['session.created', 'turn.completed', 'session.ended']);
    expect(seen.every(({ data }) => data.session.id === session.id)).toBe(true);
    expect(JSON.stringify(seen)).not.toContain('private words');
    expect(seen.find(({ type }) => type === 'session.ended')?.data.session.status).toBe('archived');

    const withText = (await events(full.id)).find(({ type }) => type === 'turn.completed');
    expect(withText?.data.turn?.text).toBe('Echo: private words');
    // Both get the event under the same ID.
    expect(withText?.id).toBe(seen.find(({ type }) => type === 'turn.completed')?.id);
    const jobs = await api.db.owner
      .selectFrom('jobs')
      .select('key')
      .where('kind', '=', 'event.deliver')
      .execute();
    const listed = [...(await deliveries(plain.id)), ...(await deliveries(full.id))];
    expect(new Set(jobs.map(({ key }) => key))).toEqual(new Set(listed.map(({ id }) => id)));
  });

  it('say that a turn failed, and why only with content', async () => {
    const plain = await subscribe({ eventTypes: ['turn.failed'] });
    const full = await subscribe({ eventTypes: ['turn.failed'], includeContent: true });
    await run('/fail private reason');
    expect((await events(plain.id)).map(({ data }) => data.turn?.error)).toEqual([undefined]);
    expect((await events(full.id)).map(({ data }) => data.turn?.error)).toEqual(['private reason']);
  });

  it('get only the types and the project they asked for', async () => {
    const project = await admin.post<{ id: string }>(`${ORG}/projects`, { slug: 'quiet', name: 'Quiet' });
    const elsewhere = await subscribe({ projectId: project.body.id });
    const few = await subscribe({ eventTypes: ['session.created'] });
    const off = await subscribe({ enabled: false });
    const session = await api.createSession(member, { firstMessage: 'hello' });
    await member.call('PATCH', `${ORG}/sessions/${session.id}`, { status: 'archived' });
    expect(await events(elsewhere.id)).toEqual([]);
    expect(await events(off.id)).toEqual([]);
    expect((await events(few.id)).map(({ type }) => type)).toEqual(['session.created']);
  });

  it('hear nothing of what was refused', async () => {
    const all = await subscribe();
    await member.post(`${ORG}/sessions`, { projectId: crypto.randomUUID(), harness: 'fake' });
    expect(await events(all.id)).toEqual([]);
  });

  it('only go to public https addresses here', async () => {
    for (const url of [
      'http://receiver.example.test/',
      'https://127.0.0.1/',
      'https://[::1]/',
      'https://169.254.169.254/latest',
      'https://192.168.0.1/',
      'https://user:password@receiver.example.test/',
      'ftp://receiver.example.test/',
      'nonsense',
    ]) {
      const answer = await admin.post(PATH, input({ url }));
      expect(answer.status, url).toBe(400);
    }
    const { id } = await subscribe();
    const changed = await admin.call('PATCH', `${PATH}/${id}`, { url: 'https://10.0.0.1/' });
    expect(changed.status).toBe(400);
  });

  it('are for admins of the organization, and show their secret once', async () => {
    const { id, secret } = await subscribe();
    expect((await member.get(PATH)).status).toBe(403);
    expect((await member.post(PATH, input())).status).toBe(403);
    expect((await member.get(`${PATH}/${id}/deliveries`)).status).toBe(403);
    await api.db.owner
      .updateTable('memberships')
      .set({ role: 'admin' })
      .where('organization_id', '=', api.globex.organizationId)
      .where('user_id', '=', api.acme.userId)
      .execute();
    expect((await admin.get(`/api/v1/orgs/globex/subscriptions/${id}`)).status).toBe(404);
    expect(
      (await admin.post('/api/v1/orgs/globex/subscriptions', input({ projectId: api.acme.projectId })))
        .status,
    ).toBe(404);
    const view = await admin.get(`${PATH}/${id}`);
    EventSubscriptionView.strict().parse(view.body);
    expect(JSON.stringify(view.body)).not.toContain(secret);
    expect(JSON.stringify(await api.audit())).not.toContain(secret);
    expect(api.logs.join('')).not.toContain(secret);
  });

  it('can have an event sent again once its delivery has ended', async () => {
    const { id } = await subscribe({ eventTypes: ['session.created'] });
    await api.createSession(member);
    const [delivery] = await deliveries(id);
    const path = `${PATH}/${id}/deliveries/${delivery?.id ?? ''}/redeliver`;
    expect((await admin.post(path)).body.error.code).toBe('conflict');
    await api.db.owner
      .updateTable('event_deliveries')
      .set({ status: 'failed', next_attempt_at: null, finished_at: new Date() })
      .where('subscription_id', '=', id)
      .execute();
    expect((await member.post(path)).status).toBe(403);
    const again = await admin.post<EventDeliveryView & ErrorEnvelope>(path);
    expect(again.status).toBe(202);
    expect(again.body).toMatchObject({
      status: 'pending',
      eventId: delivery?.eventId,
      redeliveryOf: delivery?.id,
    });
    const other = await subscribe();
    expect((await admin.post(`${PATH}/${other.id}/deliveries/${delivery?.id ?? ''}/redeliver`)).status).toBe(
      404,
    );
  });

  it('are changed and removed', async () => {
    const { id } = await subscribe();
    const changed = await admin.call<EventSubscriptionView>('PATCH', `${PATH}/${id}`, {
      name: 'Other',
      enabled: false,
    });
    expect(changed.body).toMatchObject({ name: 'Other', enabled: false, disabledReason: 'user' });
    expect((await admin.call('DELETE', `${PATH}/${id}`)).status).toBe(204);
    expect((await admin.get(`${PATH}/${id}`)).status).toBe(404);
  });
});
