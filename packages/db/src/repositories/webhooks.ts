import type {
  CreateWebhookEndpoint,
  ErrorCode,
  UpdateWebhookEndpoint,
  WebhookDeliveryView,
  WebhookEndpointView,
} from '@yoke/contracts';
import { type Selectable, sql } from 'kysely';
import type { Db } from '../client.ts';
import type { Database } from '../schema.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { isoOrNull, newId, storableText, toJson } from '../values.ts';
import { idCursor, type Page } from './page.ts';

type Config = Omit<WebhookEndpointView, 'id' | 'path' | 'owner' | 'previousSecretUntil' | 'createdAt'>;

/** A place that other systems send to. Its secrets are references. */
export interface WebhookEndpoint extends Config {
  id: string;
  ownerUserId: string;
  secretId: string;
  previousSecretId: string | null;
  previousSecretUntil: Date | null;
  createdAt: Date;
}

const toEndpoint = (row: Selectable<Database['webhook_endpoints']>): WebhookEndpoint => ({
  id: row.id,
  name: row.name,
  projectId: row.project_id,
  ownerUserId: row.owner_user_id,
  harness: row.harness,
  harnessAccountId: row.harness_account_id,
  harnessAccountPoolId: row.harness_account_pool_id,
  providerProfileId: row.provider_profile_id,
  connectorIds: row.connector_ids,
  repository: row.repository,
  promptTemplate: row.prompt_template,
  mode: row.mode,
  conversationKeyPath: row.conversation_key_path,
  signatureScheme: row.signature_scheme,
  deliveryIdHeader: row.delivery_id_header,
  storePayloadExcerpt: row.store_payload_excerpt,
  rateLimitPerMinute: row.rate_limit_per_minute,
  enabled: row.enabled,
  secretId: row.secret_id,
  previousSecretId: row.previous_secret_id,
  previousSecretUntil: row.previous_secret_until,
  createdAt: row.created_at,
});

/** The organization of an endpoint, for a request that has no user. Undefined when there is none. */
export async function findWebhookOrganization(db: Db, endpointId: string): Promise<string | undefined> {
  const { rows } = await sql<{ id: string | null }>`
    select webhook_endpoint_organization(${endpointId}) as id`.execute(db);
  return rows[0]?.id ?? undefined;
}

/** Endpoints that were not removed, newest first. */
export async function listWebhookEndpoints(
  trx: Trx,
  tenant: TenantScope,
  filter: { id?: string } = {},
): Promise<WebhookEndpoint[]> {
  let select = trx
    .selectFrom('webhook_endpoints')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('removed_at', 'is', null);
  if (filter.id !== undefined) select = select.where('id', '=', filter.id);
  return (await select.orderBy('id', 'desc').execute()).map(toEndpoint);
}

/** Creates an endpoint that belongs to the acting user. */
export async function createWebhookEndpoint(
  trx: Trx,
  ctx: TenantContext,
  input: Omit<CreateWebhookEndpoint, 'secret' | 'deliveryIdHeader'> & {
    deliveryIdHeader: string;
    secretId: string;
    now: Date;
  },
): Promise<WebhookEndpoint> {
  const row = await trx
    .insertInto('webhook_endpoints')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      name: storableText(input.name),
      project_id: input.projectId,
      owner_user_id: ctx.userId,
      harness: input.harness,
      harness_account_id: input.harnessAccountId,
      harness_account_pool_id: input.harnessAccountPoolId,
      provider_profile_id: input.providerProfileId,
      connector_ids: toJson(input.connectorIds),
      repository: input.repository && toJson(input.repository),
      prompt_template: storableText(input.promptTemplate),
      mode: input.mode,
      conversation_key_path: input.conversationKeyPath,
      signature_scheme: input.signatureScheme,
      delivery_id_header: input.deliveryIdHeader.toLowerCase(),
      store_payload_excerpt: input.storePayloadExcerpt,
      rate_limit_per_minute: input.rateLimitPerMinute,
      enabled: input.enabled,
      secret_id: input.secretId,
      created_at: input.now,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return toEndpoint(row);
}

export async function updateWebhookEndpoint(
  trx: Trx,
  tenant: TenantScope,
  endpointId: string,
  patch: UpdateWebhookEndpoint & {
    removedAt?: Date;
    secrets?: { secretId: string; previousSecretId: string | null; previousSecretUntil: Date | null };
  },
): Promise<WebhookEndpoint> {
  const row = await trx
    .updateTable('webhook_endpoints')
    .set((eb) => ({
      // Setting one column to itself keeps an empty patch valid.
      enabled: patch.enabled ?? eb.ref('enabled'),
      name: patch.name === undefined ? undefined : storableText(patch.name),
      harness_account_id: patch.harnessAccountId,
      harness_account_pool_id: patch.harnessAccountPoolId,
      provider_profile_id: patch.providerProfileId,
      connector_ids: patch.connectorIds && toJson(patch.connectorIds),
      repository: patch.repository && toJson(patch.repository),
      prompt_template: patch.promptTemplate === undefined ? undefined : storableText(patch.promptTemplate),
      mode: patch.mode,
      conversation_key_path: patch.conversationKeyPath,
      delivery_id_header: patch.deliveryIdHeader?.toLowerCase(),
      store_payload_excerpt: patch.storePayloadExcerpt,
      rate_limit_per_minute: patch.rateLimitPerMinute,
      removed_at: patch.removedAt,
      ...(patch.secrets && {
        secret_id: patch.secrets.secretId,
        previous_secret_id: patch.secrets.previousSecretId,
        previous_secret_until: patch.secrets.previousSecretUntil,
      }),
    }))
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', endpointId)
    .returningAll()
    .executeTakeFirstOrThrow();
  return toEndpoint(row);
}

/** Keeps the endpoint's row until the transaction ends, so that changes of its secrets take turns. */
export async function lockWebhookEndpoint(trx: Trx, tenant: TenantScope, endpointId: string): Promise<void> {
  await trx
    .selectFrom('webhook_endpoints')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', endpointId)
    .forNoKeyUpdate()
    .execute();
}

export interface WebhookDelivery {
  id: string;
  status: WebhookDeliveryView['status'];
  sessionId: string | null;
  turnId: string | null;
  error: WebhookDeliveryView['error'];
  payloadSha256: string;
}

const toDelivery = (row: Selectable<Database['webhook_deliveries']>): WebhookDelivery => ({
  id: row.id,
  status: row.status,
  sessionId: row.session_id,
  turnId: row.turn_id,
  error:
    row.error_code === null
      ? null
      : { code: row.error_code, message: row.error_message ?? '', retryable: row.retryable },
  payloadSha256: row.payload_sha256,
});

/** Another request recorded the same signed content at the same moment. Try again. */
export class ConcurrentDeliveryError extends Error {
  override readonly name = 'ConcurrentDeliveryError';
}

/**
 * Records a delivery before anything is done for it. Finds the first one when it was sent before,
 * with the same ID or with the same signed content under another.
 */
export async function recordWebhookDelivery(
  trx: Trx,
  tenant: TenantScope,
  input: {
    endpointId: string;
    externalId: string;
    /** Identifies what the signature covers. */
    signedSha256: string;
    payloadSha256: string;
    payloadExcerpt: string | null;
    now: Date;
  },
): Promise<{ deliveryId: string; created: boolean; payloadSha256: string }> {
  const { organizationId } = tenant;
  const seen = await trx
    .selectFrom('webhook_signatures as s')
    .innerJoin('webhook_deliveries as d', 'd.id', 's.delivery_id')
    .select(['d.id', 'd.payload_sha256'])
    .where('s.organization_id', '=', organizationId)
    .where('s.endpoint_id', '=', input.endpointId)
    .where('s.signed_sha256', '=', input.signedSha256)
    .executeTakeFirst();
  if (seen) return { deliveryId: seen.id, created: false, payloadSha256: seen.payload_sha256 };
  const id = newId();
  const inserted = await trx
    .insertInto('webhook_deliveries')
    .values({
      id,
      organization_id: organizationId,
      endpoint_id: input.endpointId,
      external_id: input.externalId,
      payload_sha256: input.payloadSha256,
      payload_excerpt: input.payloadExcerpt === null ? null : storableText(input.payloadExcerpt),
      status: 'processing',
      received_at: input.now,
    })
    .onConflict((conflict) => conflict.columns(['endpoint_id', 'external_id']).doNothing())
    .returning('id')
    .executeTakeFirst();
  const row = await trx
    .selectFrom('webhook_deliveries')
    .select(['id', 'payload_sha256'])
    .where('organization_id', '=', organizationId)
    .where('endpoint_id', '=', input.endpointId)
    .where('external_id', '=', input.externalId)
    .executeTakeFirstOrThrow();
  const found = { deliveryId: row.id, created: inserted !== undefined, payloadSha256: row.payload_sha256 };
  // An ID that comes with another body is refused, so nothing else may be known by this signature.
  if (row.payload_sha256 !== input.payloadSha256) return found;
  const signature = await trx
    .insertInto('webhook_signatures')
    .values({
      organization_id: organizationId,
      endpoint_id: input.endpointId,
      signed_sha256: input.signedSha256,
      delivery_id: row.id,
    })
    .onConflict((conflict) => conflict.doNothing())
    .returning('delivery_id')
    .executeTakeFirst();
  if (!signature && inserted) throw new ConcurrentDeliveryError('recorded at the same time');
  return found;
}

/** The delivery, locked until the transaction ends: whoever sends it again meanwhile waits here. */
export async function lockWebhookDelivery(
  trx: Trx,
  tenant: TenantScope,
  deliveryId: string,
): Promise<WebhookDelivery | undefined> {
  const row = await trx
    .selectFrom('webhook_deliveries')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', deliveryId)
    .forUpdate()
    .executeTakeFirst();
  return row && toDelivery(row);
}

/** Counts a repeat that got the stored answer. */
export async function countWebhookDuplicate(
  trx: Trx,
  tenant: TenantScope,
  deliveryId: string,
): Promise<void> {
  await trx
    .updateTable('webhook_deliveries')
    .set((eb) => ({ duplicates: eb('duplicates', '+', 1) }))
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', deliveryId)
    .execute();
}

/** Stores what became of a delivery. `again` counts another attempt at one that had ended before. */
export async function finishWebhookDelivery(
  trx: Trx,
  tenant: TenantScope,
  deliveryId: string,
  result: (
    | { status: 'accepted'; sessionId: string; turnId: string }
    | {
        status: 'refused' | 'failed';
        error: { code: ErrorCode; message: string; retryable: boolean };
      }
  ) & { again: boolean; now: Date },
): Promise<void> {
  const error = result.status === 'accepted' ? null : result.error;
  await trx
    .updateTable('webhook_deliveries')
    .set((eb) => ({
      status: result.status,
      session_id: result.status === 'accepted' ? result.sessionId : null,
      turn_id: result.status === 'accepted' ? result.turnId : null,
      error_code: error?.code ?? null,
      error_message: error?.message ?? null,
      retryable: error?.retryable ?? false,
      attempts: result.again ? eb('attempts', '+', 1) : eb.ref('attempts'),
      finished_at: result.now,
    }))
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', deliveryId)
    // A concurrent attempt may have been accepted after this one was refused.
    .where('status', '<>', 'accepted')
    .execute();
}

/** Newest first. */
export async function listWebhookDeliveries(
  trx: Trx,
  tenant: TenantScope,
  query: { endpointId: string; cursor?: string | undefined; limit: number },
): Promise<Page<WebhookDeliveryView>> {
  let select = trx
    .selectFrom('webhook_deliveries')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('endpoint_id', '=', query.endpointId);
  if (query.cursor !== undefined) select = select.where('id', '<', idCursor(query.cursor));
  const rows = await select
    .orderBy('id', 'desc')
    .limit(query.limit + 1)
    .execute();
  const shown = rows.slice(0, query.limit);
  return {
    items: shown.map((row) => ({
      ...toDelivery(row),
      externalId: row.external_id,
      attempts: row.attempts,
      duplicates: row.duplicates,
      payloadExcerpt: row.payload_excerpt,
      receivedAt: row.received_at.toISOString(),
      finishedAt: isoOrNull(row.finished_at),
    })),
    nextCursor: rows.length > shown.length ? (shown.at(-1)?.id ?? null) : null,
  };
}

/**
 * The session that deliveries with this key continue, or null for a new key. The key stays locked
 * until the transaction ends, so two first deliveries cannot both start a session.
 */
export async function lockWebhookConversation(
  trx: Trx,
  tenant: TenantScope,
  { endpointId, key }: { endpointId: string; key: string },
): Promise<string | null> {
  const row = await trx
    .insertInto('webhook_conversations')
    .values({
      organization_id: tenant.organizationId,
      endpoint_id: endpointId,
      conversation_key: storableText(key),
      session_id: null,
    })
    // Rewriting the key changes nothing, but locks and returns the row that is there.
    .onConflict((conflict) =>
      conflict
        .columns(['endpoint_id', 'conversation_key'])
        .doUpdateSet((eb) => ({ conversation_key: eb.ref('excluded.conversation_key') })),
    )
    .returning('session_id')
    .executeTakeFirstOrThrow();
  return row.session_id;
}

export async function setWebhookConversation(
  trx: Trx,
  tenant: TenantScope,
  { endpointId, key, sessionId }: { endpointId: string; key: string; sessionId: string },
): Promise<void> {
  await trx
    .updateTable('webhook_conversations')
    .set({ session_id: sessionId })
    .where('organization_id', '=', tenant.organizationId)
    .where('endpoint_id', '=', endpointId)
    .where('conversation_key', '=', storableText(key))
    .execute();
}
