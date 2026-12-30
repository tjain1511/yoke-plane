import {
  AccountPoolView,
  ApiTokenView,
  type CreateAccountPool,
  CreatedApiToken,
  CreatedEventSubscription,
  CreatedWebhookEndpoint,
  type CreateEventSubscription,
  type CreatePersonalToken,
  type CreateServiceToken,
  type CreateWebhookEndpoint,
  EventDeliveryView,
  EventSubscriptionView,
  page,
  type UpdateAccountPool,
  type UpdateEventSubscription,
  type UpdateWebhookEndpoint,
  WebhookDeliveryView,
  WebhookEndpointView,
} from '@yoke/contracts';
import { z } from 'zod';
import type { Send } from './client.ts';

const TokenPage = page(ApiTokenView);
const PoolPage = page(AccountPoolView);
const WebhookPage = page(WebhookEndpointView);
const WebhookDeliveryPage = page(WebhookDeliveryView);
const SubscriptionPage = page(EventSubscriptionView);
const EventDeliveryPage = page(EventDeliveryView);
const Ignored = z.unknown();

/** The two settings that decide about new tokens, as they apply to the person. */
const TokenPolicy = z
  .object({
    settings: z.array(z.object({ key: z.string(), effective: z.object({ value: z.unknown() }) })),
  })
  .transform(({ settings }) => {
    const valueOf = (key: string) => settings.find((setting) => setting.key === key)?.effective.value;
    const longest = valueOf('api.maxTokenLifetimeDays');
    return {
      enabled: valueOf('api.tokensEnabled') !== false,
      /** Null when the API did not say. It checks again anyway. */
      maxLifetimeDays: typeof longest === 'number' ? longest : null,
    };
  });
export type TokenPolicy = z.infer<typeof TokenPolicy>;

const DELIVERIES_PER_PAGE = '25';

/** Tokens, account pools, webhooks and event subscriptions. Part of the client in `client.ts`. */
export function automationApi(send: Send) {
  const id = encodeURIComponent;
  const orgPath = (org: string) => `/api/v1/orgs/${id(org)}`;
  const MINE = '/api/v1/me/tokens';
  const tokens = (org: string) => `${orgPath(org)}/tokens`;
  const pools = (org: string) => `${orgPath(org)}/harness-account-pools`;
  const webhooks = (org: string) => `${orgPath(org)}/webhooks`;
  const subscriptions = (org: string) => `${orgPath(org)}/subscriptions`;
  const deliveries = (path: string, cursor: string | undefined) => {
    const query = new URLSearchParams({
      limit: DELIVERIES_PER_PAGE,
      ...(cursor !== undefined && { cursor }),
    });
    return `${path}/deliveries?${query.toString()}`;
  };

  return {
    tokenPolicy: (org: string, signal?: AbortSignal) =>
      send('GET', `${orgPath(org)}/settings?userId=me`, { schema: TokenPolicy, signal }),
    /** The person's own tokens, in all of their organizations. */
    personalTokens: (signal?: AbortSignal) => send('GET', MINE, { schema: TokenPage, signal }),
    createPersonalToken: (body: CreatePersonalToken) => send('POST', MINE, { schema: CreatedApiToken, body }),
    revokePersonalToken: (tokenId: string) =>
      send('DELETE', `${MINE}/${id(tokenId)}`, { schema: ApiTokenView }),
    organizationTokens: (org: string, signal?: AbortSignal) =>
      send('GET', tokens(org), { schema: TokenPage, signal }),
    createServiceToken: (org: string, body: CreateServiceToken) =>
      send('POST', tokens(org), { schema: CreatedApiToken, body }),
    revokeOrganizationToken: (org: string, tokenId: string) =>
      send('DELETE', `${tokens(org)}/${id(tokenId)}`, { schema: ApiTokenView }),

    accountPools: (org: string, signal?: AbortSignal) =>
      send('GET', pools(org), { schema: PoolPage, signal }),
    createAccountPool: (org: string, body: CreateAccountPool, idempotencyKey: string) =>
      send('POST', pools(org), { schema: AccountPoolView, body, idempotencyKey }),
    updateAccountPool: (org: string, poolId: string, body: UpdateAccountPool) =>
      send('PATCH', `${pools(org)}/${id(poolId)}`, { schema: AccountPoolView, body }),
    removeAccountPool: (org: string, poolId: string) =>
      send('DELETE', `${pools(org)}/${id(poolId)}`, { schema: Ignored }),

    webhooks: (org: string, signal?: AbortSignal) =>
      send('GET', webhooks(org), { schema: WebhookPage, signal }),
    webhook: (org: string, webhookId: string, signal?: AbortSignal) =>
      send('GET', `${webhooks(org)}/${id(webhookId)}`, { schema: WebhookEndpointView, signal }),
    createWebhook: (org: string, body: CreateWebhookEndpoint) =>
      send('POST', webhooks(org), { schema: CreatedWebhookEndpoint, body }),
    updateWebhook: (org: string, webhookId: string, body: UpdateWebhookEndpoint) =>
      send('PATCH', `${webhooks(org)}/${id(webhookId)}`, { schema: WebhookEndpointView, body }),
    rotateWebhookSecret: (org: string, webhookId: string) =>
      send('POST', `${webhooks(org)}/${id(webhookId)}/rotate-secret`, {
        schema: CreatedWebhookEndpoint,
        body: {},
      }),
    removeWebhook: (org: string, webhookId: string) =>
      send('DELETE', `${webhooks(org)}/${id(webhookId)}`, { schema: Ignored }),
    webhookDeliveries: (org: string, webhookId: string, cursor: string | undefined, signal?: AbortSignal) =>
      send('GET', deliveries(`${webhooks(org)}/${id(webhookId)}`, cursor), {
        schema: WebhookDeliveryPage,
        signal,
      }),

    subscriptions: (org: string, signal?: AbortSignal) =>
      send('GET', subscriptions(org), { schema: SubscriptionPage, signal }),
    subscription: (org: string, subscriptionId: string, signal?: AbortSignal) =>
      send('GET', `${subscriptions(org)}/${id(subscriptionId)}`, { schema: EventSubscriptionView, signal }),
    createSubscription: (org: string, body: CreateEventSubscription) =>
      send('POST', subscriptions(org), { schema: CreatedEventSubscription, body }),
    updateSubscription: (org: string, subscriptionId: string, body: UpdateEventSubscription) =>
      send('PATCH', `${subscriptions(org)}/${id(subscriptionId)}`, { schema: EventSubscriptionView, body }),
    removeSubscription: (org: string, subscriptionId: string) =>
      send('DELETE', `${subscriptions(org)}/${id(subscriptionId)}`, { schema: Ignored }),
    eventDeliveries: (
      org: string,
      subscriptionId: string,
      cursor: string | undefined,
      signal?: AbortSignal,
    ) =>
      send('GET', deliveries(`${subscriptions(org)}/${id(subscriptionId)}`, cursor), {
        schema: EventDeliveryPage,
        signal,
      }),
    redeliver: (org: string, subscriptionId: string, deliveryId: string) =>
      send('POST', `${subscriptions(org)}/${id(subscriptionId)}/deliveries/${id(deliveryId)}/redeliver`, {
        schema: EventDeliveryView,
      }),
  };
}
