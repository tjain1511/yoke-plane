import {
  type AccountPoolView,
  type ApiTokenView,
  CreateAccountPool,
  CreateEventSubscription,
  CreatePersonalToken,
  type CreateSession,
  CreateServiceToken,
  CreateWebhookEndpoint,
  type EventDeliveryView,
  type EventSubscriptionView,
  type PooledAccount,
  UpdateAccountPool,
  UpdateEventSubscription,
  UpdateWebhookEndpoint,
  type WebhookDeliveryView,
  type WebhookEndpointView,
} from '@yoke/contracts';
import { CONNECTOR_IDS } from './demo-connectors.ts';
import {
  COLLEAGUE_ID,
  demoId,
  ME,
  personOf,
  PROJECT_ID,
  SESSION_IDS,
  timestamps,
  USER_ID,
} from './demo-data.ts';
import { ACCOUNT_IDS, harnessAccounts } from './demo-settings.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ACME = demoId('002', 1);

export const POOL_IDS = { shared: demoId('014', 1), resting: demoId('014', 2) } as const;
export const WEBHOOK_IDS = { issues: demoId('015', 1), builds: demoId('015', 2) } as const;
export const SUBSCRIPTION_IDS = { chat: demoId('016', 1), broken: demoId('016', 2) } as const;

export function apiTokens(now: number): ApiTokenView[] {
  const at = timestamps(now);
  const token = (
    number: number,
    view: Pick<ApiTokenView, 'name' | 'prefix' | 'scopes'> & Partial<ApiTokenView>,
  ): ApiTokenView => ({
    id: demoId('013', number),
    kind: 'personal',
    organizationId: ACME,
    role: null,
    projectId: null,
    status: 'active',
    createdBy: personOf(USER_ID),
    createdAt: at(-12 * DAY),
    expiresAt: at(78 * DAY),
    lastUsedAt: null,
    revokedAt: null,
    ...view,
  });
  return [
    token(1, {
      name: 'My laptop',
      prefix: 'yk_demo4f1aa1f4',
      scopes: ['project.read', 'session.read_own', 'session.create', 'session.message', 'session.end'],
      lastUsedAt: at(-6 * MINUTE),
    }),
    token(2, {
      name: 'Old script',
      prefix: 'yk_demo90beeb09',
      scopes: ['session.read_own'],
      status: 'expired',
      createdAt: at(-120 * DAY),
      expiresAt: at(-30 * DAY),
      lastUsedAt: at(-41 * DAY),
    }),
    token(3, {
      name: 'Build server',
      prefix: 'yk_demo7c2dd2c7',
      kind: 'service',
      role: 'member',
      projectId: PROJECT_ID,
      scopes: ['project.read', 'session.read_own', 'session.create', 'session.message', 'session.end'],
      lastUsedAt: at(-2 * HOUR),
    }),
    token(4, {
      name: 'Usage report',
      prefix: 'yk_demo1e8888e1',
      kind: 'service',
      role: 'admin',
      scopes: ['usage.read', 'audit.read'],
      createdBy: null,
    }),
    token(5, {
      name: 'Notebook',
      prefix: 'yk_demo5b0330b5',
      scopes: ['session.read_own', 'session.create'],
      createdBy: personOf(COLLEAGUE_ID),
      lastUsedAt: at(-3 * DAY),
    }),
    token(6, {
      name: 'Previous build server',
      prefix: 'yk_demo33aaaa33',
      kind: 'service',
      role: 'member',
      scopes: ['session.create'],
      status: 'revoked',
      createdAt: at(-90 * DAY),
      revokedAt: at(-12 * DAY),
    }),
  ];
}

export function accountPools(now: number): AccountPoolView[] {
  const at = timestamps(now);
  const account = (id: string, label: string, view: Partial<PooledAccount> = {}): PooledAccount => ({
    id,
    label,
    status: 'ready',
    activeSessions: 0,
    coolingUntil: null,
    coolingReason: null,
    lastAssignedAt: null,
    ...view,
  });
  return [
    {
      id: POOL_IDS.shared,
      name: 'Claude keys',
      harness: 'claude-code',
      maxSessionsPerAccount: 5,
      createdAt: at(-15 * DAY),
      accounts: [
        account(ACCOUNT_IDS.shared, 'Acme shared key', {
          activeSessions: 2,
          lastAssignedAt: at(-9 * MINUTE),
        }),
        account(demoId('011', 3), 'Key of the research team', {
          status: 'cooling',
          activeSessions: 1,
          coolingUntil: at(4 * MINUTE),
          coolingReason: 'rate_limit',
          lastAssignedAt: at(-22 * MINUTE),
        }),
        account(demoId('011', 4), 'Key for night jobs', {
          status: 'busy',
          activeSessions: 5,
          lastAssignedAt: at(-2 * HOUR),
        }),
      ],
    },
    {
      id: POOL_IDS.resting,
      name: 'Trial keys',
      harness: 'claude-code',
      maxSessionsPerAccount: 1,
      createdAt: at(-2 * DAY),
      accounts: [
        account(demoId('011', 5), 'Trial key', {
          status: 'cooling',
          coolingUntil: at(18 * MINUTE),
          coolingReason: 'authentication',
          lastAssignedAt: at(-30 * MINUTE),
        }),
        account(demoId('011', 6), 'Earlier trial key', { status: 'revoked' }),
      ],
    },
  ];
}

export function webhookEndpoints(now: number): WebhookEndpointView[] {
  const at = timestamps(now);
  const webhook = (
    view: Pick<WebhookEndpointView, 'id' | 'name' | 'promptTemplate'> & Partial<WebhookEndpointView>,
  ): WebhookEndpointView => ({
    path: `/hooks/v1/${view.id}`,
    projectId: PROJECT_ID,
    harness: 'claude-code',
    harnessAccountId: null,
    harnessAccountPoolId: null,
    providerProfileId: null,
    repository: null,
    connectorIds: [],
    mode: 'new_session',
    conversationKeyPath: null,
    signatureScheme: 'yoke_v1',
    deliveryIdHeader: 'yoke-delivery-id',
    storePayloadExcerpt: false,
    rateLimitPerMinute: 60,
    enabled: true,
    owner: personOf(USER_ID),
    previousSecretUntil: null,
    createdAt: at(-8 * DAY),
    ...view,
  });
  return [
    webhook({
      id: WEBHOOK_IDS.issues,
      name: 'New issues',
      promptTemplate:
        'Look into issue {{issue.number}}: {{issue.title}}\n\n{{issue.body}}\n\nFind the cause and suggest a fix. Do not change anything yet.',
      harnessAccountPoolId: POOL_IDS.shared,
      connectorIds: [CONNECTOR_IDS.github],
      mode: 'message_to_session_by_key',
      conversationKeyPath: 'issue.number',
      signatureScheme: 'github',
      deliveryIdHeader: 'x-github-delivery',
      storePayloadExcerpt: true,
      previousSecretUntil: at(19 * HOUR),
    }),
    webhook({
      id: WEBHOOK_IDS.builds,
      name: 'Failed builds',
      promptTemplate: 'The build {{build.id}} on {{build.branch}} failed. Find out why.',
      harnessAccountId: ACCOUNT_IDS.shared,
      enabled: false,
      owner: personOf(COLLEAGUE_ID),
    }),
  ];
}

export function webhookDeliveries(now: number): WebhookDeliveryView[] {
  const at = timestamps(now);
  const delivery = (
    number: number,
    receivedMs: number,
    view: Partial<WebhookDeliveryView>,
  ): WebhookDeliveryView => ({
    id: demoId('017', number),
    externalId: `${String(number)}a7c0e10-5d1f-11f0-8de9-0242ac120002`,
    status: 'accepted',
    sessionId: SESSION_IDS.approval,
    turnId: null,
    error: null,
    attempts: 1,
    duplicates: 0,
    payloadSha256: 'c0ffee00'.repeat(8),
    payloadExcerpt: null,
    receivedAt: at(receivedMs),
    finishedAt: at(receivedMs + 400),
    ...view,
  });
  const excerpt = (title: string) =>
    JSON.stringify({ action: 'opened', issue: { number: 7, title, body: '[removed]' } }, null, 2);
  return [
    delivery(4, -2 * MINUTE, {
      payloadExcerpt: excerpt('The redirect after the login is broken'),
      duplicates: 1,
    }),
    delivery(3, -50 * MINUTE, {
      status: 'refused',
      sessionId: null,
      error: {
        code: 'account_pool_exhausted',
        message: 'no account of this pool can take a session now',
        retryable: true,
      },
      attempts: 3,
      payloadExcerpt: excerpt('Export stops after 1,000 rows'),
    }),
    delivery(2, -5 * HOUR, {
      status: 'refused',
      sessionId: null,
      error: {
        code: 'connector_not_allowed',
        message: 'this connector is disabled',
        retryable: false,
      },
    }),
    delivery(1, -26 * HOUR, { sessionId: SESSION_IDS.failed }),
  ];
}

export function eventSubscriptions(now: number): EventSubscriptionView[] {
  const at = timestamps(now);
  return [
    {
      id: SUBSCRIPTION_IDS.chat,
      name: 'Team chat',
      url: 'https://chat.example.test/hooks/yoke',
      eventTypes: ['turn.completed', 'turn.failed', 'approval.required'],
      projectId: null,
      includeContent: true,
      enabled: true,
      disabledReason: null,
      consecutiveFailures: 0,
      createdAt: at(-10 * DAY),
    },
    {
      id: SUBSCRIPTION_IDS.broken,
      name: 'Old dashboard',
      url: 'https://dashboard.example.test/events',
      eventTypes: ['session.created', 'session.ended'],
      projectId: PROJECT_ID,
      includeContent: false,
      enabled: false,
      disabledReason: 'failures',
      consecutiveFailures: 20,
      createdAt: at(-60 * DAY),
    },
  ];
}

export function eventDeliveries(now: number): EventDeliveryView[] {
  const at = timestamps(now);
  const delivery = (
    number: number,
    createdMs: number,
    view: Partial<EventDeliveryView>,
  ): EventDeliveryView => ({
    id: demoId('018', number),
    eventId: demoId('019', number),
    eventType: 'turn.completed',
    sessionId: SESSION_IDS.failed,
    status: 'delivered',
    attempts: 1,
    nextAttemptAt: null,
    responseStatus: 200,
    error: null,
    redeliveryOf: null,
    createdAt: at(createdMs),
    finishedAt: at(createdMs + 300),
    ...view,
  });
  return [
    delivery(4, -3 * MINUTE, {
      eventType: 'approval.required',
      sessionId: SESSION_IDS.approval,
      status: 'pending',
      attempts: 3,
      nextAttemptAt: at(2 * MINUTE),
      responseStatus: 503,
      error: 'the receiver answered with status 503',
      finishedAt: null,
    }),
    delivery(3, -20 * MINUTE, { eventId: demoId('019', 1), redeliveryOf: demoId('018', 1) }),
    delivery(2, -25 * MINUTE, { eventType: 'turn.failed' }),
    delivery(1, -7 * HOUR, {
      status: 'failed',
      attempts: 10,
      responseStatus: null,
      error: 'the receiver did not answer in time',
    }),
  ];
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const list = (items: unknown[]) => json({ items, nextCursor: null });
const refuse = (status: number, code: string, message: string, details = {}) =>
  json({ error: { code, message, details } }, status);
const missing = () => refuse(404, 'not_found', 'There is no such entry.');
const invalid = (path: string, message: string) =>
  refuse(422, 'validation_failed', 'the request is not valid', { fields: [{ path, message }] });

/** Long and obviously invented. */
const madeUp = (prefix: string) =>
  `${prefix}_demo_not_a_real_secret_${crypto.randomUUID().replaceAll('-', '')}`;

/** The part of the demo backend behind the automation pages. It calls nobody. */
export function createDemoAutomation(now: number) {
  let tokens = apiTokens(now);
  let pools = accountPools(now);
  let webhooks = webhookEndpoints(now);
  let subscriptions = eventSubscriptions(now);
  let sent = eventDeliveries(now);

  function createToken(
    input: CreatePersonalToken | CreateServiceToken,
    kind: ApiTokenView['kind'],
    organizationId: string,
  ) {
    const token = madeUp('yk');
    const created: ApiTokenView = {
      id: crypto.randomUUID(),
      kind,
      organizationId,
      name: input.name,
      prefix: token.slice(0, 15),
      scopes: input.scopes,
      role: 'role' in input ? input.role : null,
      projectId: input.projectId ?? null,
      status: 'active',
      createdBy: personOf(USER_ID),
      createdAt: new Date().toISOString(),
      expiresAt: timestamps(Date.now())(input.expiresInDays * DAY),
      lastUsedAt: null,
      revokedAt: null,
    };
    tokens = [created, ...tokens];
    return json({ ...created, token }, 201);
  }
  function revokeToken(id: string | undefined) {
    const token = tokens.find((item) => item.id === id);
    if (!token) return missing();
    const revoked: ApiTokenView = { ...token, status: 'revoked', revokedAt: new Date().toISOString() };
    tokens = tokens.map((item) => (item === token ? revoked : item));
    return json(revoked);
  }

  /** `/me/tokens`. */
  function personalRoute(method: string, id: string | undefined, body: unknown): Response {
    if (method === 'DELETE') return revokeToken(id);
    if (method === 'POST') {
      const input = CreatePersonalToken.parse(body);
      return createToken(input, 'personal', input.organizationId);
    }
    return list(tokens.filter(({ kind, createdBy }) => kind === 'personal' && createdBy?.id === USER_ID));
  }

  const members = (accountIds: string[], before: PooledAccount[] = []): PooledAccount[] => {
    const known = [...before, ...accountPools(now).flatMap(({ accounts }) => accounts)];
    return accountIds.map(
      (id) =>
        known.find((account) => account.id === id) ?? {
          id,
          label: harnessAccounts(now).find((account) => account.id === id)?.label ?? 'New account',
          status: 'ready',
          activeSessions: 0,
          coolingUntil: null,
          coolingReason: null,
          lastAssignedAt: null,
        },
    );
  };
  function poolRoute(method: string, id: string | undefined, body: unknown): Response {
    if (id === undefined && method === 'GET') return list(pools);
    if (id === undefined) {
      const { accountIds, ...input } = CreateAccountPool.parse(body);
      if (pools.some(({ name }) => name === input.name)) {
        return refuse(409, 'conflict', 'a pool with this name already exists');
      }
      const created: AccountPoolView = {
        ...input,
        id: crypto.randomUUID(),
        accounts: members(accountIds),
        createdAt: new Date().toISOString(),
      };
      pools = [...pools, created];
      return json(created, 201);
    }
    const pool = pools.find((item) => item.id === id);
    if (!pool) return missing();
    if (method === 'DELETE') {
      pools = pools.filter((item) => item !== pool);
      return new Response(null, { status: 204 });
    }
    const { accountIds, name, maxSessionsPerAccount } = UpdateAccountPool.parse(body);
    const changed = {
      ...pool,
      ...(name !== undefined && { name }),
      ...(maxSessionsPerAccount !== undefined && { maxSessionsPerAccount }),
      ...(accountIds && { accounts: members(accountIds, pool.accounts) }),
    };
    pools = pools.map((item) => (item === pool ? changed : item));
    return json(changed);
  }

  function webhookRoute(method: string, [id, action]: string[], body: unknown): Response {
    if (id === undefined && method === 'GET') return list(webhooks);
    if (id === undefined) {
      const { secret = madeUp('whsec'), deliveryIdHeader, ...input } = CreateWebhookEndpoint.parse(body);
      const newId = crypto.randomUUID();
      const github = input.signatureScheme === 'github';
      const created: WebhookEndpointView = {
        ...input,
        id: newId,
        path: `/hooks/v1/${newId}`,
        deliveryIdHeader: deliveryIdHeader ?? (github ? 'x-github-delivery' : 'yoke-delivery-id'),
        owner: ME.user,
        previousSecretUntil: null,
        createdAt: new Date().toISOString(),
      };
      webhooks = [...webhooks, created];
      return json({ ...created, secret }, 201);
    }
    const webhook = webhooks.find((item) => item.id === id);
    if (!webhook) return missing();
    if (action === 'deliveries') return list(id === WEBHOOK_IDS.issues ? webhookDeliveries(now) : []);
    if (method === 'GET') return json(webhook);
    if (method === 'DELETE') {
      webhooks = webhooks.filter((item) => item !== webhook);
      return new Response(null, { status: 204 });
    }
    const change =
      action === 'rotate-secret'
        ? { previousSecretUntil: timestamps(Date.now())(DAY) }
        : Object.fromEntries(
            Object.entries(UpdateWebhookEndpoint.parse(body)).filter(([, value]) => value !== undefined),
          );
    const changed: WebhookEndpointView = { ...webhook, ...change };
    webhooks = webhooks.map((item) => (item === webhook ? changed : item));
    return json(action === 'rotate-secret' ? { ...changed, secret: madeUp('whsec') } : changed);
  }

  function subscriptionRoute(method: string, path: string[], body: unknown): Response {
    const [id, action, deliveryId] = path;
    if (id === undefined && method === 'GET') return list(subscriptions);
    const url = (body as { url?: string } | undefined)?.url;
    if (url !== undefined && !url.startsWith('https://')) {
      return invalid('url', 'must start with https:// and be a public address');
    }
    if (id === undefined) {
      const { secret = madeUp('whsec'), ...input } = CreateEventSubscription.parse(body);
      const created: EventSubscriptionView = {
        ...input,
        id: crypto.randomUUID(),
        disabledReason: null,
        consecutiveFailures: 0,
        createdAt: new Date().toISOString(),
      };
      subscriptions = [...subscriptions, created];
      return json({ ...created, secret }, 201);
    }
    const subscription = subscriptions.find((item) => item.id === id);
    if (!subscription) return missing();
    if (action === 'deliveries' && deliveryId !== undefined) {
      const delivery = sent.find((item) => item.id === deliveryId);
      if (!delivery) return missing();
      const again: EventDeliveryView = {
        ...delivery,
        id: crypto.randomUUID(),
        status: 'pending',
        attempts: 0,
        responseStatus: null,
        error: null,
        nextAttemptAt: new Date().toISOString(),
        redeliveryOf: delivery.id,
        createdAt: new Date().toISOString(),
        finishedAt: null,
      };
      sent = [again, ...sent];
      return json(again, 202);
    }
    if (action === 'deliveries') {
      const failed = sent.filter(({ status }) => status === 'failed');
      if (id === SUBSCRIPTION_IDS.chat) return list(sent);
      return list(id === SUBSCRIPTION_IDS.broken ? failed : []);
    }
    if (method === 'GET') return json(subscription);
    if (method === 'DELETE') {
      subscriptions = subscriptions.filter((item) => item !== subscription);
      return new Response(null, { status: 204 });
    }
    const change = Object.fromEntries(
      Object.entries(UpdateEventSubscription.parse(body)).filter(([, value]) => value !== undefined),
    );
    const changed: EventSubscriptionView = {
      ...subscription,
      ...change,
      ...(change['enabled'] === true && { disabledReason: null, consecutiveFailures: 0 }),
      ...(change['enabled'] === false && { disabledReason: 'user' as const }),
    };
    subscriptions = subscriptions.map((item) => (item === subscription ? changed : item));
    return json(changed);
  }

  /** `null` for a resource that is not one of these pages. */
  function route(method: string, path: string[], body: unknown): Response | null {
    const [resource, ...rest] = path;
    switch (resource) {
      case 'tokens':
        if (method === 'DELETE') return revokeToken(rest[0]);
        if (method === 'POST') return createToken(CreateServiceToken.parse(body), 'service', ACME);
        return list(tokens.filter(({ organizationId }) => organizationId === ACME));
      case 'harness-account-pools':
        return poolRoute(method, rest[0], body);
      case 'webhooks':
        return webhookRoute(method, rest, body);
      case 'subscriptions':
        return subscriptionRoute(method, rest, body);
      case 'settings':
        // What the token pages read of it.
        return method === 'GET'
          ? json({
              settings: [
                { key: 'api.tokensEnabled', effective: { value: true } },
                { key: 'api.maxTokenLifetimeDays', effective: { value: 180 } },
              ],
            })
          : null;
      default:
        return null;
    }
  }

  /** The refusal of a session whose pool has no account to give, or null. */
  function poolRefusal({ harnessAccountPoolId }: CreateSession): Response | null {
    const pool = pools.find(({ id }) => id === harnessAccountPoolId);
    if (!pool || pool.accounts.some(({ status }) => status === 'ready')) return null;
    const count = (status: PooledAccount['status']) =>
      pool.accounts.filter((account) => account.status === status).length;
    return refuse(429, 'account_pool_exhausted', 'no account of this pool can take a session now', {
      poolId: pool.id,
      revoked: count('revoked'),
      cooling: count('cooling'),
      busy: count('busy'),
      ...(count('cooling') > 0 && { retryAfterSeconds: 18 * 60 }),
    });
  }

  return { route, personalRoute, poolRefusal };
}
