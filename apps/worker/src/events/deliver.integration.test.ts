import { PublicEvent } from '@yoke/contracts';
import {
  createEventSubscription,
  type EventDelivery,
  getEventDelivery,
  listEventDeliveries,
  listEventSubscriptions,
  purgeDeliveries,
  redeliverEvent,
  updateEventSubscription,
} from '@yoke/db';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  type TestTenant,
} from '@yoke/db/testing';
import { MAX_CONSECUTIVE_FAILURES, MAX_DELIVERY_ATTEMPTS } from '@yoke/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeClock, Harness } from '../test-support.ts';
import { JobRunner } from '../jobs/runner.ts';
import { createHandlers } from '../jobs/handlers.ts';
import { createEventSender, type OutgoingEvent, type SendResult } from './send.ts';

let db: MigratedDatabase;
let acme: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme } = await loadTenants(db.owner));
});
afterAll(() => db.drop());

const SECRET = 'synthetic-receiver-secret';
const FAILED: SendResult = { ok: false, responseStatus: 503, error: 'answered with status 503' };
const OK: SendResult = { ok: true, responseStatus: 204 };

/** A subscription to `machine.status`, which a session's machine causes, and what its receiver got. */
async function subscribed(extra: { url?: string; answer?: () => SendResult } = {}) {
  await db.owner.updateTable('event_subscriptions').set({ removed_at: new Date() }).execute();
  const sent: OutgoingEvent[] = [];
  const receiver = { answer: extra.answer ?? (() => OK) };
  const h = new Harness(db.app, acme, {
    sendEvent: (event) => {
      sent.push(event);
      return Promise.resolve(receiver.answer());
    },
  });
  // Events are queued at the real time.
  h.clock.advance(5);
  const subscription = await h.in(async (trx) =>
    createEventSubscription(trx, acme, {
      name: 'Receiver',
      url: extra.url ?? 'https://receiver.example.test/in',
      eventTypes: ['machine.status'],
      projectId: null,
      includeContent: false,
      enabled: true,
      secretId: await h.secrets.put(trx, acme, { kind: 'webhook.signing', name: 'r', value: SECRET }),
      now: h.clock.now(),
    }),
  );
  const list = () =>
    h.in(async (trx) =>
      (await listEventDeliveries(trx, acme, { subscriptionId: subscription.id, limit: 100 })).items.reverse(),
    );
  const current = () =>
    h.in(async (trx) => (await listEventSubscriptions(trx, acme, { id: subscription.id }))[0]);
  /** Sends what is due. The controller's jobs stay, so that the machine causes no further events. */
  const deliver = async () => {
    const runner = runnerFor(h, DELIVERIES);
    while ((await runner.tick()) > 0) await runner.settled();
  };
  return { h, subscription, sent, receiver, list, current, deliver };
}
type Kinds = { only: string } | { except: string };
const CONTROL: Kinds = { except: 'event.deliver' };
const DELIVERIES: Kinds = { only: 'event.deliver' };
const runnerFor = (h: Harness, kinds: Kinds, concurrency = 5) =>
  new JobRunner({
    db: db.app,
    clock: h.clock,
    log: h.deps.log,
    workerId: JSON.stringify(kinds),
    handlers: createHandlers(h.deps),
    kinds,
    concurrency,
    leaseSeconds: 60,
  });
/** Only the first event that a machine causes, so that a test counts one delivery. */
async function oneDelivery(s: Awaited<ReturnType<typeof subscribed>>): Promise<EventDelivery> {
  await s.h.session();
  const control = runnerFor(s.h, CONTROL);
  await control.tick();
  await control.settled();
  const [first, ...others] = await s.list();
  await s.h.in(async (trx) => {
    for (const { id } of others) {
      await trx
        .updateTable('event_deliveries')
        .set({ status: 'failed', finished_at: new Date(), next_attempt_at: null })
        .where('id', '=', id)
        .execute();
    }
  });
  const delivery = first && (await s.h.in((trx) => getEventDelivery(trx, acme, first.id)));
  if (!delivery) throw new Error('nothing was queued');
  return delivery;
}

describe('delivering events', () => {
  it('sends each one once, with the stored body and the secret', async () => {
    const s = await subscribed();
    const delivery = await oneDelivery(s);
    await s.deliver();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ secret: SECRET, eventId: delivery.eventId, body: delivery.body });
    const event = PublicEvent.strict().parse(JSON.parse(delivery.body));
    expect(event).toMatchObject({
      id: delivery.eventId,
      type: 'machine.status',
      organizationId: acme.organizationId,
    });
    expect((await s.list())[0]).toMatchObject({ status: 'delivered', attempts: 1, responseStatus: 204 });
    await s.deliver();
    expect(s.sent).toHaveLength(1);
  });

  it('tries again later each time, with the same event, and gives up at the limit', async () => {
    const s = await subscribed({ answer: () => FAILED });
    const { id, eventId } = await oneDelivery(s);
    const waits: number[] = [];
    for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt++) {
      await s.deliver();
      expect(s.sent).toHaveLength(attempt);
      const delivery = await s.h.in((trx) => getEventDelivery(trx, acme, id));
      if (attempt === MAX_DELIVERY_ATTEMPTS) {
        expect(delivery).toMatchObject({ status: 'failed', nextAttemptAt: null, responseStatus: 503 });
        break;
      }
      const wait = ((delivery?.nextAttemptAt?.getTime() ?? 0) - s.h.clock.now().getTime()) / 1000;
      waits.push(wait);
      // Nothing before its time.
      s.h.clock.advance(wait - 1);
      await s.deliver();
      expect(s.sent).toHaveLength(attempt);
      s.h.clock.advance(2);
    }
    waits.forEach((wait, index) => {
      const base = Math.min(10 * 2 ** index, 3_600);
      expect(wait).toBeGreaterThanOrEqual(base - 0.1);
      expect(wait).toBeLessThanOrEqual(base * 1.5);
    });
    expect(new Set(s.sent.map((event) => event.eventId))).toEqual(new Set([eventId]));
    s.h.clock.advance(100_000);
    await s.deliver();
    expect(s.sent).toHaveLength(MAX_DELIVERY_ATTEMPTS);
  });

  it('is well again after one success', async () => {
    const s = await subscribed({ answer: () => FAILED });
    await oneDelivery(s);
    await s.deliver();
    expect((await s.current())?.consecutiveFailures).toBe(1);
    s.receiver.answer = () => OK;
    s.h.clock.advance(20);
    await s.deliver();
    expect((await s.current())?.consecutiveFailures).toBe(0);
    expect((await s.list())[0]).toMatchObject({ status: 'delivered', attempts: 2 });
  });

  it('disables a subscription that keeps failing, and says so', async () => {
    const s = await subscribed({ answer: () => FAILED });
    const delivery = await oneDelivery(s);
    await s.h.in((trx) =>
      trx
        .updateTable('event_subscriptions')
        .set({ consecutive_failures: MAX_CONSECUTIVE_FAILURES - 1 })
        .where('id', '=', s.subscription.id)
        .execute(),
    );
    await s.deliver();
    expect(await s.current()).toMatchObject({ enabled: false, disabledReason: 'failures' });
    expect(await s.h.audit('subscription.disable')).toMatchObject([{ failures: MAX_CONSECUTIVE_FAILURES }]);
    // What still waits is dropped, and nothing new is queued.
    s.h.clock.advance(20);
    await s.deliver();
    expect(s.sent).toHaveLength(1);
    expect((await s.list())[0]).toMatchObject({ status: 'failed', error: 'the subscription was disabled' });
    const before = (await s.list()).length;
    await s.h.session();
    await s.deliver();
    expect(await s.list()).toHaveLength(before);

    // Enabled again, the event can be sent again: the same one, as another delivery.
    await s.h.in((trx) => updateEventSubscription(trx, acme, s.subscription.id, { enabled: true }));
    s.receiver.answer = () => OK;
    const id = await s.h.in((trx) => redeliverEvent(trx, acme, delivery, s.h.clock.now()));
    await s.deliver();
    expect(s.sent[1]).toMatchObject({ deliveryId: id, eventId: delivery.eventId, body: delivery.body });
    const again = (await s.list()).find((item) => item.id === id);
    expect(again).toMatchObject({ status: 'delivered', redeliveryOf: delivery.id });
  });

  it('does not reach the services next to it', async () => {
    // The database has a name or an address of this network wherever these tests run.
    const { hostname } = new URL(process.env['TEST_DATABASE_URL'] ?? '');
    const s = await subscribed({ url: `https://${hostname}:5432/` });
    s.h.deps.sendEvent = createEventSender({ allowPrivate: false, timeoutMs: 2_000 });
    await oneDelivery(s);
    await s.deliver();
    expect((await s.list())[0]).toMatchObject({
      status: 'pending',
      responseStatus: null,
      error: 'the address is not allowed',
    });
  });

  it('keeps slow receivers and the controller apart', async () => {
    let answer: (result: SendResult) => void = () => undefined;
    const waiting = new Promise<SendResult>((resolve) => {
      answer = resolve;
    });
    const s = await subscribed();
    s.h.deps.sendEvent = () => waiting;
    await oneDelivery(s);
    const deliveries = runnerFor(s.h, DELIVERIES, 1);
    expect(await deliveries.tick()).toBe(1);
    const { turnId } = await s.h.session();
    s.h.clock.advance(1);
    const control = runnerFor(s.h, CONTROL, 1);
    while ((await control.tick()) > 0) await control.settled();
    expect((await s.h.turn(turnId)).status).toBe('queued');
    expect(s.h.calls('create') + s.h.calls('provision')).toBeGreaterThan(0);
    answer(OK);
    await deliveries.settled();
  });

  it('forgets deliveries after a month', async () => {
    const s = await subscribed();
    await oneDelivery(s);
    await s.deliver();
    const clock = new FakeClock();
    clock.advance(-86_400);
    await purgeDeliveries(db.app, clock.now());
    expect((await s.list()).length).toBeGreaterThan(0);
    clock.advance(2 * 86_400);
    expect(await purgeDeliveries(db.app, clock.now())).toBeGreaterThan(0);
    expect(await s.list()).toEqual([]);
  });
});
