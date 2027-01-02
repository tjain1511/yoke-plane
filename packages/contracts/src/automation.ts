import { z } from 'zod';
import { CoolingReason } from './accounts.ts';
import { ConnectorIds, ErrorCode, HarnessKind, Id, PageQuery, Role, Timestamp, UserRef } from './common.ts';
import { SessionRepositoryInput } from './git.ts';
import { Approval, MachineStatus, SessionStatus, TurnStatus } from './session.ts';

const Name = z.string().trim().min(1).max(120);
const distinct = (values: readonly string[]) => new Set(values).size === values.length;
const TWICE = { error: 'must not name anything twice' };

// ---------------------------------------------------------------- API tokens

/**
 * What a token can be allowed to do: names from the permission table. A token never does more than its
 * role allows, whatever its scopes say. Administration is not among them, so a stolen token cannot
 * make another one, change members or read credentials.
 */
export const TokenScope = z.enum([
  'org.read',
  'project.read',
  'session.read_own',
  'session.read_all',
  'session.create',
  'session.message',
  'session.end',
  'session.delete',
  'session.delete_all',
  'approval.answer',
  'harness_account.use',
  'connector.use',
  'skill.use',
  'plugin.use',
  /** Repositories of the person's git accounts, and sessions that work in them. */
  'git_account.use',
  /** Commits, pushes and pull requests of the person's sessions. */
  'repository.change',
  'settings.read',
  'usage.read',
  'audit.read',
]);
export type TokenScope = z.infer<typeof TokenScope>;

/** The scopes that mean something inside one project. A token for one project can have no others. */
export const PROJECT_TOKEN_SCOPES: readonly TokenScope[] = [
  'project.read',
  'session.read_own',
  'session.read_all',
  'session.create',
  'session.message',
  'session.end',
  'session.delete',
  'session.delete_all',
  'approval.answer',
  'harness_account.use',
  'connector.use',
  'skill.use',
  'plugin.use',
  'git_account.use',
  'repository.change',
];

/** `personal` acts as the user who made it. `service` belongs to the organization and is its own user. */
export const TokenKind = z.enum(['personal', 'service']);
export type TokenKind = z.infer<typeof TokenKind>;

/** Roles a service token can have. Owners are people. */
export const ServiceRole = Role.exclude(['owner']);
export type ServiceRole = z.infer<typeof ServiceRole>;

const tokenInput = {
  name: Name,
  scopes: z.array(TokenScope).min(1).refine(distinct, TWICE),
  /** Limits the token to the sessions of one project. */
  projectId: Id.optional(),
  /** At most `api.maxTokenLifetimeDays` of the organization. */
  expiresInDays: z.number().int().min(1).max(3650).default(90),
};
const PROJECT_SCOPES_ONLY = {
  path: ['scopes'],
  error: `a token for one project can only have ${PROJECT_TOKEN_SCOPES.join(', ')}`,
};
const fitsProject = (input: { projectId?: string | undefined; scopes: readonly TokenScope[] }) =>
  input.projectId === undefined || input.scopes.every((scope) => PROJECT_TOKEN_SCOPES.includes(scope));

/** A token works in one organization, also a personal one. */
export const CreatePersonalToken = z
  .strictObject({ organizationId: Id, ...tokenInput })
  .refine(fitsProject, PROJECT_SCOPES_ONLY);
export type CreatePersonalToken = z.infer<typeof CreatePersonalToken>;
export const CreateServiceToken = z
  .strictObject({ role: ServiceRole, ...tokenInput })
  .refine(fitsProject, PROJECT_SCOPES_ONLY);
export type CreateServiceToken = z.infer<typeof CreateServiceToken>;

export const ApiTokenView = z.object({
  id: Id,
  kind: TokenKind,
  organizationId: Id,
  name: z.string(),
  /** The visible start of the token: `yk_<prefix>`. */
  prefix: z.string(),
  scopes: z.array(TokenScope),
  /** Of a service token. Null for a personal one, which has its user's current role. */
  role: ServiceRole.nullable(),
  projectId: Id.nullable(),
  status: z.enum(['active', 'expired', 'revoked']),
  /** Null when they are no longer a member of the organization. */
  createdBy: UserRef.nullable(),
  createdAt: Timestamp,
  expiresAt: Timestamp,
  /** To the minute. */
  lastUsedAt: Timestamp.nullable(),
  revokedAt: Timestamp.nullable(),
});
export type ApiTokenView = z.infer<typeof ApiTokenView>;

/** The only answer that ever holds the token. */
export const CreatedApiToken = ApiTokenView.extend({ token: z.string() });
export type CreatedApiToken = z.infer<typeof CreatedApiToken>;

// ---------------------------------------------------------------- Pools of harness accounts

const poolInput = {
  name: Name,
  /** Shared accounts of the organization that sign in with an API key. */
  accountIds: z.array(Id).max(100).refine(distinct, TWICE),
  /** Sessions with a machine or a waiting turn that one account may have at once. */
  maxSessionsPerAccount: z.number().int().min(1).max(10_000),
};
export const CreateAccountPool = z.strictObject({
  ...poolInput,
  harness: HarnessKind,
  maxSessionsPerAccount: poolInput.maxSessionsPerAccount.default(5),
});
export type CreateAccountPool = z.infer<typeof CreateAccountPool>;
export const UpdateAccountPool = z.strictObject(poolInput).partial();
export type UpdateAccountPool = z.infer<typeof UpdateAccountPool>;

export const PooledAccount = z.object({
  id: Id,
  label: z.string(),
  /** `busy`: at its limit of sessions. Only a `ready` one is given to a new session. */
  status: z.enum(['ready', 'busy', 'cooling', 'revoked']),
  activeSessions: z.number().int().min(0),
  coolingUntil: Timestamp.nullable(),
  coolingReason: CoolingReason.nullable(),
  /** When a session last got it. The account that waited longest is next. */
  lastAssignedAt: Timestamp.nullable(),
});
export type PooledAccount = z.infer<typeof PooledAccount>;

export const AccountPoolView = z.object({
  id: Id,
  name: z.string(),
  harness: HarnessKind,
  maxSessionsPerAccount: z.number().int().positive(),
  accounts: z.array(PooledAccount),
  createdAt: Timestamp,
});
export type AccountPoolView = z.infer<typeof AccountPoolView>;

// ---------------------------------------------------------------- Signatures

/**
 * `yoke_v1`: `Yoke-Signature: t=<unix seconds>,v1=<hex>`, where the second part is
 * HMAC-SHA256(secret, `<t>.<raw body>`). Outbound events are signed the same way.
 * `github`: `X-Hub-Signature-256: sha256=<hex>` over the raw body, as GitHub sends it.
 */
export const SignatureScheme = z.enum(['yoke_v1', 'github']);
export type SignatureScheme = z.infer<typeof SignatureScheme>;

/** Your own, or leave it out to get a generated one. Signing uses the text as it is. */
const SigningSecret = z.string().regex(/^[\x21-\x7e]{16,200}$/, '16 to 200 visible ASCII characters');

// ---------------------------------------------------------------- Inbound webhooks

/**
 * `new_session`: every delivery starts a session. `message_to_session_by_key`: deliveries with the
 * same key continue the same session, or start another one when it has ended.
 */
export const WebhookMode = z.enum(['new_session', 'message_to_session_by_key']);
export type WebhookMode = z.infer<typeof WebhookMode>;

/** A place in the payload, such as `issue.number` or `items.0.id`. */
export const PayloadPath = z
  .string()
  .max(200)
  .regex(/^[\w$-]+(?:\.[\w$-]+)*$/, 'must be names separated by dots');

const webhookInput = {
  name: Name,
  projectId: Id,
  harness: HarnessKind,
  /** A shared account of the organization, or a pool, never both. */
  harnessAccountId: Id.nullable(),
  harnessAccountPoolId: Id.nullable(),
  /** Null: the default one. */
  providerProfileId: Id.nullable(),
  connectorIds: ConnectorIds,
  /** What its sessions work in, with a git account of its owner. Null: an empty directory. */
  repository: SessionRepositoryInput.nullable(),
  /** The message to the agent. `{{path.to.value}}` stands for a value of the payload. */
  promptTemplate: z.string().min(1).max(20_000),
  mode: WebhookMode,
  /** Which value of the payload is the key. Needed for `message_to_session_by_key`. */
  conversationKeyPath: PayloadPath.nullable(),
  signatureScheme: SignatureScheme,
  /** Header with the sender's ID of a delivery. Without it in a request, the body's hash is the ID. */
  deliveryIdHeader: z.string().regex(/^[A-Za-z0-9-]{1,100}$/, 'must be the name of a header'),
  /** Keeps the start of each payload, without what looks like a credential. */
  storePayloadExcerpt: z.boolean(),
  rateLimitPerMinute: z.number().int().min(1).max(6_000),
  enabled: z.boolean(),
};
export const CreateWebhookEndpoint = z.strictObject({
  ...webhookInput,
  harnessAccountId: webhookInput.harnessAccountId.default(null),
  harnessAccountPoolId: webhookInput.harnessAccountPoolId.default(null),
  providerProfileId: webhookInput.providerProfileId.default(null),
  connectorIds: webhookInput.connectorIds.default([]),
  repository: webhookInput.repository.default(null),
  mode: webhookInput.mode.default('new_session'),
  conversationKeyPath: webhookInput.conversationKeyPath.default(null),
  signatureScheme: webhookInput.signatureScheme.default('yoke_v1'),
  /** Default: `Yoke-Delivery-Id`, and `X-GitHub-Delivery` for `github`. */
  deliveryIdHeader: webhookInput.deliveryIdHeader.optional(),
  storePayloadExcerpt: webhookInput.storePayloadExcerpt.default(false),
  rateLimitPerMinute: webhookInput.rateLimitPerMinute.default(60),
  enabled: webhookInput.enabled.default(true),
  secret: SigningSecret.optional(),
});
export type CreateWebhookEndpoint = z.infer<typeof CreateWebhookEndpoint>;
/** Its project, harness and signature scheme stay. */
export const UpdateWebhookEndpoint = z
  .strictObject(webhookInput)
  .omit({ projectId: true, harness: true, signatureScheme: true })
  .partial();
export type UpdateWebhookEndpoint = z.infer<typeof UpdateWebhookEndpoint>;

export const WebhookEndpointView = z.object({
  id: Id,
  /** Where to send deliveries, below the address of the installation. */
  path: z.string(),
  ...webhookInput,
  /** Its sessions are theirs, under their current role. */
  owner: UserRef.nullable(),
  /** The previous secret works until then. */
  previousSecretUntil: Timestamp.nullable(),
  createdAt: Timestamp,
});
export type WebhookEndpointView = z.infer<typeof WebhookEndpointView>;

/** `secret` is shown here only. */
export const CreatedWebhookEndpoint = WebhookEndpointView.extend({ secret: z.string() });
export type CreatedWebhookEndpoint = z.infer<typeof CreatedWebhookEndpoint>;

/** The old secret keeps working for `overlapSeconds`, so that the sender can be changed meanwhile. */
export const RotateWebhookSecret = z.strictObject({
  secret: SigningSecret.optional(),
  overlapSeconds: z.number().int().min(0).max(604_800).default(86_400),
});
export type RotateWebhookSecret = z.infer<typeof RotateWebhookSecret>;

/** Answer to a delivery. A repeated one gets the same, with the header `Yoke-Duplicate: true`. */
export const WebhookAccepted = z.object({ deliveryId: Id, sessionId: Id, turnId: Id });
export type WebhookAccepted = z.infer<typeof WebhookAccepted>;

/**
 * `processing`: received, nothing started yet. `refused`: a rule was in the way, and `retryable` says
 * whether sending it again can help. `failed`: the platform's own fault; send it again.
 */
export const WebhookDeliveryStatus = z.enum(['processing', 'accepted', 'refused', 'failed']);
export type WebhookDeliveryStatus = z.infer<typeof WebhookDeliveryStatus>;
export const WebhookDeliveryView = z.object({
  id: Id,
  /** The sender's ID, or the hash of the body. */
  externalId: z.string(),
  status: WebhookDeliveryStatus,
  sessionId: Id.nullable(),
  turnId: Id.nullable(),
  error: z.object({ code: ErrorCode, message: z.string(), retryable: z.boolean() }).nullable(),
  /** How often it was tried, and how often it came again after it was accepted or refused. */
  attempts: z.number().int().min(1),
  duplicates: z.number().int().min(0),
  payloadSha256: z.string(),
  payloadExcerpt: z.string().nullable(),
  receivedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});
export type WebhookDeliveryView = z.infer<typeof WebhookDeliveryView>;

// ---------------------------------------------------------------- Outbound events

export const PublicEventType = z.enum([
  'session.created',
  'session.ended',
  'turn.completed',
  'turn.failed',
  'turn.interrupted',
  'approval.required',
  'machine.status',
]);
export type PublicEventType = z.infer<typeof PublicEventType>;

/**
 * What a subscriber receives. Fields marked "content" are there only when the subscription asked for
 * content. New fields and types can be added; ignore what you do not know.
 */
export const PublicEvent = z.object({
  /** The same for every attempt and redelivery. Use it to drop repeats. */
  id: Id,
  type: PublicEventType,
  createdAt: Timestamp,
  organizationId: Id,
  data: z.object({
    session: z.object({ id: Id, projectId: Id, harness: HarnessKind, status: SessionStatus }),
    turn: z
      .object({
        id: Id,
        status: TurnStatus,
        /** Content: the agent's last message of the turn. */
        text: z.string().optional(),
        /** Content: why it failed. */
        error: z.string().optional(),
      })
      .optional(),
    approval: Approval.pick({ id: true, turnId: true, connector: true, tool: true, expiresAt: true })
      /** Content. */
      .extend({ arguments: z.unknown().optional() })
      .optional(),
    machine: z
      .object({ generation: z.number().int(), status: MachineStatus, failure: z.string().nullable() })
      .optional(),
  }),
});
export type PublicEvent = z.infer<typeof PublicEvent>;

const subscriptionInput = {
  name: Name,
  /** https only, and no private address, unless this installation allows them for development. */
  url: z.url({ protocol: /^https?$/ }).max(2_000),
  eventTypes: z.array(PublicEventType).min(1).refine(distinct, TWICE),
  /** Null: every project. */
  projectId: Id.nullable(),
  includeContent: z.boolean(),
  enabled: z.boolean(),
};
export const CreateEventSubscription = z.strictObject({
  ...subscriptionInput,
  projectId: subscriptionInput.projectId.default(null),
  includeContent: subscriptionInput.includeContent.default(false),
  enabled: subscriptionInput.enabled.default(true),
  secret: SigningSecret.optional(),
});
export type CreateEventSubscription = z.infer<typeof CreateEventSubscription>;
/** Enabling one that was disabled after failures starts its count again. */
export const UpdateEventSubscription = z.strictObject(subscriptionInput).partial();
export type UpdateEventSubscription = z.infer<typeof UpdateEventSubscription>;

export const EventSubscriptionView = z.object({
  id: Id,
  ...subscriptionInput,
  /** `failures`: the platform disabled it because the receiver kept failing. */
  disabledReason: z.enum(['user', 'failures']).nullable(),
  consecutiveFailures: z.number().int().min(0),
  createdAt: Timestamp,
});
export type EventSubscriptionView = z.infer<typeof EventSubscriptionView>;
/** `secret` is shown here only. */
export const CreatedEventSubscription = EventSubscriptionView.extend({ secret: z.string() });
export type CreatedEventSubscription = z.infer<typeof CreatedEventSubscription>;

export const EventDeliveryView = z.object({
  id: Id,
  eventId: Id,
  eventType: PublicEventType,
  sessionId: Id,
  status: z.enum(['pending', 'delivered', 'failed']),
  attempts: z.number().int().min(0),
  nextAttemptAt: Timestamp.nullable(),
  /** HTTP status of the last answer. */
  responseStatus: z.number().int().nullable(),
  error: z.string().nullable(),
  /** The delivery that this one repeats. */
  redeliveryOf: Id.nullable(),
  createdAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});
export type EventDeliveryView = z.infer<typeof EventDeliveryView>;

export const DeliveryListQuery = PageQuery;
