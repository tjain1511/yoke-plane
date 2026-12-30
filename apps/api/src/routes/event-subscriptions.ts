import { AddressNotAllowedError, checkPublicUrl } from '@yoke/config';
import {
  type CreatedEventSubscription,
  CreateEventSubscription,
  DeliveryListQuery,
  type EventSubscriptionView,
  Id,
  UpdateEventSubscription,
} from '@yoke/contracts';
import {
  createEventSubscription,
  type EventSubscription,
  getEventDelivery,
  getProject,
  listEventDeliveries,
  listEventSubscriptions,
  redeliverEvent,
  updateEventSubscription,
} from '@yoke/db';
import { newSigningSecret } from '@yoke/secrets';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { requirePermission, type TenantCall, type TenantRoutes } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';

const SubscriptionParams = z.object({ subscriptionId: Id });
const DeliveryParams = z.object({ deliveryId: Id });
type Deps = Pick<ApiDependencies, 'config' | 'secrets'>;

const viewOf = ({ secretId: _secret, createdAt, ...view }: EventSubscription): EventSubscriptionView => ({
  ...view,
  createdAt: createdAt.toISOString(),
});

/** Finds mistakes early. The worker checks again, with the address a name leads to, when it connects. */
function checkUrl(config: Deps['config'], value: string): void {
  const url = new URL(value);
  const problem =
    url.username !== '' || url.password !== ''
      ? 'must not hold a user name or password; the signature proves who sends'
      : null;
  try {
    if (problem === null && !config.YOKE_ALLOW_PRIVATE_CONNECTORS) checkPublicUrl(url);
  } catch (error) {
    if (!(error instanceof AddressNotAllowedError)) throw error;
    throw new ApiError('validation_failed', 'the request is not valid', {
      details: { fields: [{ path: 'url', message: 'must start with https:// and be a public address' }] },
    });
  }
  if (problem === null) return;
  throw new ApiError('validation_failed', 'the request is not valid', {
    details: { fields: [{ path: 'url', message: problem }] },
  });
}

async function subscriptionOf(call: TenantCall): Promise<EventSubscription> {
  requirePermission(call, 'automation.manage');
  const { subscriptionId } = parse(SubscriptionParams, call.request.params);
  const [subscription] = await listEventSubscriptions(call.trx, call.ctx, { id: subscriptionId });
  if (!subscription) throw notFound('subscription');
  return subscription;
}

async function checkProject({ trx, ctx }: TenantCall, projectId: string | null | undefined): Promise<void> {
  if (projectId && !(await getProject(trx, ctx, projectId))) throw notFound('project');
}

const audit = (call: TenantCall, action: string, id: string, detail: Record<string, unknown>) =>
  appendUserAction(
    call.trx,
    { ...call.ctx, action: `subscription.${action}`, target: { type: 'event_subscription', id }, detail },
    call.now,
  );

/** Outbound events. The worker sends them. Creating takes no `Idempotency-Key`, as for webhooks. */
export function registerEventSubscriptionRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  { config, secrets }: Deps,
): void {
  app.get(
    '/subscriptions',
    tenant(async (call) => {
      requirePermission(call, 'automation.manage');
      const items = (await listEventSubscriptions(call.trx, call.ctx)).map(viewOf);
      return { items, nextCursor: null };
    }),
  );

  app.get(
    '/subscriptions/:subscriptionId',
    tenant(async (call) => viewOf(await subscriptionOf(call))),
  );

  app.post(
    '/subscriptions',
    tenant(async (call): Promise<CreatedEventSubscription> => {
      const { trx, ctx, now } = call;
      requirePermission(call, 'automation.manage');
      const { secret = newSigningSecret(), ...input } = parse(CreateEventSubscription, call.request.body);
      checkUrl(config, input.url);
      await checkProject(call, input.projectId);
      const secretId = await secrets.put(trx, ctx, {
        kind: 'webhook.signing',
        name: input.name,
        value: secret,
      });
      const subscription = await createEventSubscription(trx, ctx, { ...input, secretId, now });
      const { eventTypes, projectId, includeContent } = subscription;
      const { host } = new URL(input.url);
      await audit(call, 'create', subscription.id, { host, eventTypes, projectId, includeContent });
      call.reply.code(201);
      return { ...viewOf(subscription), secret };
    }),
  );

  app.patch(
    '/subscriptions/:subscriptionId',
    tenant(async (call) => {
      const { id } = await subscriptionOf(call);
      const patch = parse(UpdateEventSubscription, call.request.body);
      if (patch.url !== undefined) checkUrl(config, patch.url);
      await checkProject(call, patch.projectId);
      const after = await updateEventSubscription(call.trx, call.ctx, id, patch);
      await audit(call, 'update', id, {
        changed: Object.keys(patch),
        ...(patch.url !== undefined && { host: new URL(patch.url).host }),
      });
      return viewOf(after);
    }),
  );

  // What is still queued for it is dropped.
  app.delete(
    '/subscriptions/:subscriptionId',
    tenant(async (call) => {
      const { id, secretId } = await subscriptionOf(call);
      await updateEventSubscription(call.trx, call.ctx, id, { removedAt: call.now });
      await secrets.revoke(call.trx, call.ctx, secretId);
      await audit(call, 'remove', id, {});
      call.reply.code(204);
      return undefined;
    }),
  );

  app.get(
    '/subscriptions/:subscriptionId/deliveries',
    tenant(async (call) => {
      const { cursor, limit } = parse(DeliveryListQuery, call.request.query);
      const { id: subscriptionId } = await subscriptionOf(call);
      return listEventDeliveries(call.trx, call.ctx, { subscriptionId, cursor, limit });
    }),
  );

  app.post(
    '/subscriptions/:subscriptionId/deliveries/:deliveryId/redeliver',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      const subscription = await subscriptionOf(call);
      const { deliveryId } = parse(DeliveryParams, call.request.params);
      const delivery = await getEventDelivery(trx, ctx, deliveryId);
      if (delivery?.subscriptionId !== subscription.id) throw notFound('delivery');
      if (delivery.status === 'pending') {
        throw new ApiError('conflict', 'this delivery is still being tried');
      }
      if (!subscription.enabled) throw new ApiError('conflict', 'enable the subscription first');
      const id = await redeliverEvent(trx, ctx, delivery, now);
      await audit(call, 'redeliver', subscription.id, { deliveryId, eventId: delivery.eventId });
      const { items } = await listEventDeliveries(trx, ctx, {
        subscriptionId: subscription.id,
        id,
        limit: 1,
      });
      call.reply.code(202);
      return items[0];
    }),
  );
}
