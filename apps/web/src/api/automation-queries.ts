import type {
  CreateAccountPool,
  CreatedEventSubscription,
  CreatedWebhookEndpoint,
  CreateEventSubscription,
  CreatePersonalToken,
  CreateServiceToken,
  CreateWebhookEndpoint,
  EventSubscriptionView,
  TokenKind,
  UpdateAccountPool,
  UpdateEventSubscription,
  UpdateWebhookEndpoint,
  WebhookEndpointView,
} from '@yoke/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServices } from '../services.tsx';
import { useSecretCommand } from './queries.ts';

export type { TokenPolicy } from './automation.ts';

/** Below the organization like all others, so that they are forgotten with it. */
const keys = {
  tokens: (org: string) => ['org', org, 'tokens'] as const,
  personalTokens: (org: string) => ['org', org, 'tokens', 'personal'] as const,
  organizationTokens: (org: string) => ['org', org, 'tokens', 'organization'] as const,
  tokenPolicy: (org: string) => ['org', org, 'token-policy'] as const,
  pools: (org: string) => ['org', org, 'account-pools'] as const,
  webhooks: (org: string) => ['org', org, 'webhooks'] as const,
  webhook: (org: string, id: string) => ['org', org, 'webhooks', id] as const,
  webhookDeliveries: (org: string, id: string) => ['org', org, 'webhooks', id, 'deliveries'] as const,
  subscriptions: (org: string) => ['org', org, 'subscriptions'] as const,
  subscription: (org: string, id: string) => ['org', org, 'subscriptions', id] as const,
  eventDeliveries: (org: string, id: string) => ['org', org, 'subscriptions', id, 'deliveries'] as const,
};

/** These change without anybody at this page, and there is no event stream for them. */
const REFRESH_MS = 15_000;

// ---------------------------------------------------------------- Tokens

export function useTokenPolicy(org: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.tokenPolicy(org),
    queryFn: ({ signal }) => api.tokenPolicy(org, signal),
  });
}

export function usePersonalTokens(org: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.personalTokens(org),
    queryFn: ({ signal }) => api.personalTokens(signal),
  });
}

export function useOrganizationTokens(org: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.organizationTokens(org),
    queryFn: ({ signal }) => api.organizationTokens(org, signal),
  });
}

export type NewToken =
  { kind: 'personal'; input: CreatePersonalToken } | { kind: 'service'; input: CreateServiceToken };

/** The answer holds the token. It goes to the caller and into no cache. */
export function useCreateToken(org: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useSecretCommand(
    ({ kind, input }: NewToken) =>
      kind === 'personal' ? api.createPersonalToken(input) : api.createServiceToken(org, input),
    () => void queryClient.invalidateQueries({ queryKey: keys.tokens(org) }),
  );
}

/** `as`: the person's own token, or any token of the organization, which needs more rights. */
export function useRevokeToken(org: string, as: TokenKind) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (tokenId: string) =>
      as === 'personal' ? api.revokePersonalToken(tokenId) : api.revokeOrganizationToken(org, tokenId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.tokens(org) }),
  });
}

// ---------------------------------------------------------------- Pools

export function useAccountPools(org: string, { enabled = true }: { enabled?: boolean } = {}) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.pools(org),
    queryFn: ({ signal }) => api.accountPools(org, signal),
    refetchInterval: REFRESH_MS,
    enabled,
  });
}

export function useCreateAccountPool(org: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ input, idempotencyKey }: { input: CreateAccountPool; idempotencyKey: string }) =>
      api.createAccountPool(org, input, idempotencyKey),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.pools(org) }),
  });
}

export function useUpdateAccountPool(org: string, poolId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (change: UpdateAccountPool) => api.updateAccountPool(org, poolId, change),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.pools(org) }),
  });
}

export function useRemoveAccountPool(org: string, poolId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.removeAccountPool(org, poolId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.pools(org) }),
  });
}

// ---------------------------------------------------------------- Webhooks

export function useWebhooks(org: string) {
  const { api } = useServices();
  return useQuery({ queryKey: keys.webhooks(org), queryFn: ({ signal }) => api.webhooks(org, signal) });
}

export function useWebhook(org: string, webhookId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.webhook(org, webhookId),
    queryFn: ({ signal }) => api.webhook(org, webhookId, signal),
  });
}

function useStoreWebhook(org: string) {
  const queryClient = useQueryClient();
  return (webhook: WebhookEndpointView | CreatedWebhookEndpoint) => {
    // The answer to a new secret holds it. What is kept is the webhook without it.
    const { secret: _secret, ...kept } = { secret: undefined, ...webhook };
    queryClient.setQueryData<WebhookEndpointView>(keys.webhook(org, webhook.id), kept);
    void queryClient.invalidateQueries({ queryKey: keys.webhooks(org), exact: true });
  };
}

export function useCreateWebhook(org: string) {
  const { api } = useServices();
  return useSecretCommand(
    (input: CreateWebhookEndpoint) => api.createWebhook(org, input),
    useStoreWebhook(org),
  );
}

export function useRotateWebhookSecret(org: string) {
  const { api } = useServices();
  return useSecretCommand(
    (webhookId: string) => api.rotateWebhookSecret(org, webhookId),
    useStoreWebhook(org),
  );
}

export function useUpdateWebhook(org: string, webhookId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (change: UpdateWebhookEndpoint) => api.updateWebhook(org, webhookId, change),
    onSuccess: useStoreWebhook(org),
  });
}

export function useRemoveWebhook(org: string, webhookId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.removeWebhook(org, webhookId),
    // Not the webhook itself: its page is still open, and it would answer "not found".
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.webhooks(org), exact: true }),
  });
}

export function useWebhookDeliveries(org: string, webhookId: string, cursor: string | undefined) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...keys.webhookDeliveries(org, webhookId), cursor ?? null],
    queryFn: ({ signal }) => api.webhookDeliveries(org, webhookId, cursor, signal),
    refetchInterval: REFRESH_MS,
  });
}

// ---------------------------------------------------------------- Event subscriptions

export function useSubscriptions(org: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.subscriptions(org),
    queryFn: ({ signal }) => api.subscriptions(org, signal),
  });
}

export function useSubscription(org: string, subscriptionId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.subscription(org, subscriptionId),
    queryFn: ({ signal }) => api.subscription(org, subscriptionId, signal),
    // The platform can disable it at any time.
    refetchInterval: REFRESH_MS,
  });
}

function useStoreSubscription(org: string) {
  const queryClient = useQueryClient();
  return (subscription: EventSubscriptionView | CreatedEventSubscription) => {
    const { secret: _secret, ...kept } = { secret: undefined, ...subscription };
    queryClient.setQueryData<EventSubscriptionView>(keys.subscription(org, subscription.id), kept);
    void queryClient.invalidateQueries({ queryKey: keys.subscriptions(org), exact: true });
  };
}

export function useCreateSubscription(org: string) {
  const { api } = useServices();
  return useSecretCommand(
    (input: CreateEventSubscription) => api.createSubscription(org, input),
    useStoreSubscription(org),
  );
}

export function useUpdateSubscription(org: string, subscriptionId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (change: UpdateEventSubscription) => api.updateSubscription(org, subscriptionId, change),
    onSuccess: useStoreSubscription(org),
  });
}

export function useRemoveSubscription(org: string, subscriptionId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.removeSubscription(org, subscriptionId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.subscriptions(org), exact: true }),
  });
}

export function useEventDeliveries(org: string, subscriptionId: string, cursor: string | undefined) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...keys.eventDeliveries(org, subscriptionId), cursor ?? null],
    queryFn: ({ signal }) => api.eventDeliveries(org, subscriptionId, cursor, signal),
    refetchInterval: REFRESH_MS,
  });
}

export function useRedeliver(org: string, subscriptionId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (deliveryId: string) => api.redeliver(org, subscriptionId, deliveryId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.eventDeliveries(org, subscriptionId) }),
  });
}
