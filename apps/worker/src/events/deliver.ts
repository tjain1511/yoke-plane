import {
  abandonDelivery,
  appendAudit,
  disableFailingSubscription,
  type EventDelivery,
  getEventDelivery,
  listEventSubscriptions,
  recordDeliveryAttempt,
  type TenantScope,
  withTenant,
} from '@yoke/db';
import { deliveryDelaySeconds, MAX_CONSECUTIVE_FAILURES, MAX_DELIVERY_ATTEMPTS } from '@yoke/domain';
import { type ControllerDeps, secondsAfter } from '../controller/deps.ts';
import { DONE, type JobOutcome } from '../jobs/runner.ts';
import { deliveries } from '../metrics.ts';

interface Prepared {
  delivery: EventDelivery;
  url: string;
  secret: string;
}

/**
 * Sends an event to a subscriber once. A failure is no failure of the job: the job waits for the next
 * attempt. A crash after sending sends again, with the same event ID.
 */
export async function deliverEvent(
  { db, clock, secrets, sendEvent }: ControllerDeps,
  tenant: TenantScope,
  { deliveryId }: { deliveryId: string },
): Promise<JobOutcome> {
  const next = await withTenant(db, tenant, async (trx): Promise<JobOutcome | Prepared> => {
    const delivery = await getEventDelivery(trx, tenant, deliveryId);
    if (delivery?.status !== 'pending') return DONE;
    // The attempt was recorded, but the worker stopped before it could put the job off.
    if (delivery.nextAttemptAt && delivery.nextAttemptAt > clock.now()) {
      return { status: 'defer', runAt: delivery.nextAttemptAt, reason: 'waits for the next attempt' };
    }
    const [subscription] = await listEventSubscriptions(trx, tenant, { id: delivery.subscriptionId });
    if (!subscription?.enabled) {
      const error = subscription ? 'the subscription was disabled' : 'the subscription was removed';
      await abandonDelivery(trx, tenant, { deliveryId, error, now: clock.now() });
      return DONE;
    }
    const context = { subscriptionId: subscription.id };
    // The list of deliveries is the record of its use.
    const use = { purpose: 'event delivery', context, repeated: true };
    const secret = await secrets.resolve(trx, tenant, subscription.secretId, use);
    return { delivery, url: subscription.url, secret };
  });
  if ('status' in next) return next;

  const { delivery, url, secret } = next;
  const { eventId, eventType, body } = delivery;
  const result = await sendEvent({ url, secret, deliveryId, eventId, eventType, body, now: clock.now() });
  const now = clock.now();
  const attempts = delivery.attempts + 1;
  deliveries.inc({
    outcome: result.ok ? 'delivered' : attempts < MAX_DELIVERY_ATTEMPTS ? 'failed' : 'given_up',
  });
  return withTenant(db, tenant, async (trx) => {
    if (result.ok) {
      await recordDeliveryAttempt(trx, tenant, delivery, { ...result, now });
      return DONE;
    }
    const nextAttemptAt =
      attempts < MAX_DELIVERY_ATTEMPTS
        ? secondsAfter(now, deliveryDelaySeconds(attempts, Math.random()))
        : null;
    const failures = await recordDeliveryAttempt(trx, tenant, delivery, { ...result, nextAttemptAt, now });
    if (
      failures >= MAX_CONSECUTIVE_FAILURES &&
      (await disableFailingSubscription(trx, tenant, delivery.subscriptionId))
    ) {
      await appendAudit(trx, tenant, {
        at: now,
        actorUserId: null,
        actorKind: 'system',
        action: 'subscription.disable',
        targetType: 'event_subscription',
        targetId: delivery.subscriptionId,
        outcome: 'ok',
        detail: { reason: 'failures', failures, lastError: result.error },
      });
    }
    return nextAttemptAt ? { status: 'defer', runAt: nextAttemptAt, reason: result.error } : DONE;
  });
}

/** The job itself kept failing, which is a problem here and not the receiver's. */
export async function abandonEvent(
  { db, clock }: ControllerDeps,
  tenant: TenantScope,
  { deliveryId }: { deliveryId: string },
): Promise<void> {
  const end = { deliveryId, error: 'could not be sent', now: clock.now() };
  await withTenant(db, tenant, (trx) => abandonDelivery(trx, tenant, end));
}
