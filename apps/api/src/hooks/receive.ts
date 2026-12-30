import { createHash } from 'node:crypto';
import type { CreateSession, ErrorCode, Role, WebhookAccepted } from '@yoke/contracts';
import {
  ConcurrentDeliveryError,
  countWebhookDuplicate,
  findWebhookOrganization,
  finishWebhookDelivery,
  getMembershipRole,
  getSession,
  listWebhookEndpoints,
  lockWebhookConversation,
  lockWebhookDelivery,
  recordWebhookDelivery,
  setWebhookConversation,
  takeRateLimit,
  type TenantScope,
  type WebhookEndpoint,
  withTenant,
} from '@yoke/db';
import { conversationKey, payloadExcerpt, renderTemplate } from '@yoke/domain';
import { GITHUB_SIGNATURE_HEADER, verifySignature, YOKE_SIGNATURE_HEADER } from '@yoke/secrets';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditUserAction } from '../audit.ts';
import { rateLimited } from '../auth/api-token.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError } from '../http/errors.ts';
import { type Action, type Caller, nameInLogs, stayMember, writableSession } from '../http/tenant.ts';
import { refusals } from '../metrics.ts';
import { sendMessage, startSession } from '../session-start.ts';

export const MAX_PAYLOAD_BYTES = 1_048_576;

const EXTERNAL_ID = /^[\x21-\x7e]{1,200}$/;
const JSON_TYPE = /^application\/(?:[\w.-]+\+)?json(?:\s*;.*)?$/i;

/** Refusals that go away by themselves. Anything else needs somebody to change something. */
const RETRYABLE: ReadonlySet<ErrorCode> = new Set([
  'quota_exceeded',
  'budget_exceeded',
  'account_pool_exhausted',
  'rate_limited',
  'conflict',
  'internal',
]);

type Deps = ApiDependencies;
interface Verified {
  tenant: TenantScope;
  endpoint: WebhookEndpoint;
  /** Hash of what the signature covers. */
  signed: string;
}

const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

/** The same answer whether the webhook is missing or the signature wrong, so nobody can look for them. */
const unsigned = () =>
  new ApiError('signature_invalid', 'there is no such webhook, or the signature is not valid');

async function verify(
  { db, clock, secrets }: Deps,
  request: FastifyRequest,
  body: Buffer,
): Promise<Verified> {
  const params = z.object({ endpointId: z.uuid() }).safeParse(request.params);
  const organizationId = params.success
    ? await findWebhookOrganization(db, params.data.endpointId)
    : undefined;
  if (!params.success || organizationId === undefined) throw unsigned();
  const tenant = { organizationId };
  return withTenant(db, tenant, async (trx) => {
    const [endpoint] = await listWebhookEndpoints(trx, tenant, { id: params.data.endpointId });
    if (!endpoint) throw unsigned();
    const now = clock.now();
    const { secretId, previousSecretId, previousSecretUntil } = endpoint;
    const refs = [secretId];
    if (previousSecretId !== null && previousSecretUntil && previousSecretUntil > now) {
      refs.push(previousSecretId);
    }
    const values: string[] = [];
    for (const ref of refs) {
      const context = { webhookId: endpoint.id };
      // Anybody can send requests here, so they must not be able to fill the audit log.
      values.push(await secrets.resolve(trx, tenant, ref, { purpose: 'webhook', context, repeated: true }));
    }
    const scheme = endpoint.signatureScheme;
    const header = request.headers[scheme === 'github' ? GITHUB_SIGNATURE_HEADER : YOKE_SIGNATURE_HEADER];
    const checked = verifySignature(scheme, { header, body, secrets: values, now });
    if (!checked.ok) {
      request.log.warn({ webhookId: endpoint.id, reason: checked.reason }, 'refused a webhook signature');
      throw unsigned();
    }
    return { tenant, endpoint, signed: checked.signed };
  });
}

/** What the sender calls this delivery, or the hash of the body when it has no name. */
function externalIdOf(request: FastifyRequest, endpoint: WebhookEndpoint, bodyHash: string): string {
  const id = request.headers[endpoint.deliveryIdHeader];
  if (id === undefined || id === '') return `sha256:${bodyHash}`;
  if (typeof id === 'string' && EXTERNAL_ID.test(id)) return id;
  throw new ApiError('validation_failed', 'the delivery ID must be 1 to 200 visible ASCII characters');
}

function parsePayload(body: Buffer): object {
  let payload: unknown;
  try {
    payload = JSON.parse(body.toString('utf8'));
  } catch {
    // The parser's message quotes the body.
    throw new ApiError('validation_failed', 'the body is not valid JSON');
  }
  if (typeof payload === 'object' && payload !== null) return payload;
  throw new ApiError('validation_failed', 'the body must be a JSON object or array');
}

/** Starts or continues a session, by the same rules as for the endpoint's owner at the dashboard. */
async function act(
  call: Action,
  deps: Deps,
  endpoint: WebhookEndpoint,
  payload: object,
): Promise<{ sessionId: string; turnId: string }> {
  const { trx, ctx } = call;
  const rendered = renderTemplate(endpoint.promptTemplate, payload);
  if (!rendered.ok) {
    const problem = rendered.error === 'empty' ? 'is empty' : 'is too long';
    throw new ApiError('validation_failed', `the message made from the template ${problem}`);
  }
  let key: string | null = null;
  if (endpoint.mode === 'message_to_session_by_key') {
    key = conversationKey(payload, endpoint.conversationKeyPath ?? '');
    if (key === null) {
      throw new ApiError('validation_failed', 'the payload has no text or number at the conversation key');
    }
    const sessionId = await lockWebhookConversation(trx, ctx, { endpointId: endpoint.id, key });
    const current = sessionId === null ? undefined : await getSession(trx, ctx, sessionId);
    if (current?.status === 'open') {
      const session = await writableSession(call, current.id, 'session.message');
      // It may have been ended while this request waited for its lock.
      if (session.status === 'open') {
        const { turnId } = await sendMessage(call, deps, session, { body: rendered.value });
        return { sessionId: session.id, turnId };
      }
    }
  }
  const input: CreateSession = {
    projectId: endpoint.projectId,
    harness: endpoint.harness,
    firstMessage: rendered.value,
    connectorIds: endpoint.connectorIds,
    ...(endpoint.repository !== null && { repository: endpoint.repository }),
    ...(endpoint.providerProfileId !== null && { providerProfileId: endpoint.providerProfileId }),
    ...(endpoint.harnessAccountId !== null && { harnessAccountId: endpoint.harnessAccountId }),
    ...(endpoint.harnessAccountPoolId !== null && { harnessAccountPoolId: endpoint.harnessAccountPoolId }),
  };
  const { session, first } = await startSession(call, deps, input);
  if (!first) throw new Error('a session with a first message has no turn');
  if (key !== null) {
    await setWebhookConversation(trx, ctx, { endpointId: endpoint.id, key, sessionId: session.id });
  }
  return { sessionId: session.id, turnId: first.turnId };
}

type Outcome =
  | { answer: WebhookAccepted; duplicate: boolean }
  /** It was refused before, and trying again cannot help. */
  | { refusedBefore: ErrorCode }
  | { refusal: ApiError; status: 'refused' | 'failed'; again: boolean };

/**
 * Deals with a recorded delivery once. Its row stays locked meanwhile, so a repeat that arrives
 * during the work waits for the result, and one after a crash finds the row and does the work.
 */
async function process(
  deps: Deps,
  request: FastifyRequest,
  { tenant, endpoint }: Verified,
  role: Role | undefined,
  { deliveryId, payload }: { deliveryId: string; payload: object },
): Promise<Outcome> {
  const { db, clock } = deps;
  let again = false;
  try {
    return await withTenant(db, tenant, async (trx): Promise<Outcome> => {
      const delivery = await lockWebhookDelivery(trx, tenant, deliveryId);
      if (!delivery) throw new Error('a recorded delivery is missing');
      const { sessionId, turnId } = delivery;
      if (delivery.status === 'accepted' && sessionId !== null && turnId !== null) {
        await countWebhookDuplicate(trx, tenant, deliveryId);
        return { answer: { deliveryId, sessionId, turnId }, duplicate: true };
      }
      if (delivery.status === 'refused' && delivery.error?.retryable === false) {
        await countWebhookDuplicate(trx, tenant, deliveryId);
        return { refusedBefore: delivery.error.code };
      }
      again = delivery.status !== 'processing';
      if (!role) throw new ApiError('forbidden', 'the owner of the webhook is no longer a member');
      const ctx: Caller = {
        ...tenant,
        userId: endpoint.ownerUserId,
        role,
        via: { kind: 'webhook', id: endpoint.id },
      };
      const call: Action = { trx, ctx, now: clock.now(), requestId: request.id };
      await stayMember(call);
      const started = await act(call, deps, endpoint, payload);
      await finishWebhookDelivery(trx, tenant, deliveryId, {
        status: 'accepted',
        ...started,
        again,
        now: call.now,
      });
      return { answer: { deliveryId, ...started }, duplicate: false };
    });
  } catch (error) {
    if (error instanceof ApiError) return { refusal: error, status: 'refused', again };
    request.log.error({ err: error, webhookId: endpoint.id, deliveryId }, 'a webhook delivery failed');
    return { refusal: new ApiError('internal', 'something went wrong'), status: 'failed', again };
  }
}

/** Where other systems send webhooks. There is no user here: the signature is what lets a request in. */
export function registerWebhookReceiver(app: FastifyInstance, deps: Deps): void {
  const { db, clock } = deps;
  // The signature covers the bytes as they came.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser(JSON_TYPE, { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body);
  });

  app.post('/hooks/v1/:endpointId', { bodyLimit: MAX_PAYLOAD_BYTES }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const verified = await verify(deps, request, body);
    const { tenant, endpoint, signed } = verified;
    nameInLogs(request, reply, tenant);
    if (!endpoint.enabled) throw new ApiError('forbidden', 'this webhook is turned off');
    const limit = { bucket: `webhook:${endpoint.id}`, perMinute: endpoint.rateLimitPerMinute };
    const taken = await withTenant(db, tenant, (trx) =>
      takeRateLimit(trx, tenant, { ...limit, now: clock.now() }),
    );
    if (!taken.allowed) throw rateLimited('to this webhook', taken.retryAfterSeconds);
    const payload = parsePayload(body);
    // GitHub's test after a webhook is set up. It is no event, and must not start anything.
    if (endpoint.signatureScheme === 'github' && request.headers['x-github-event'] === 'ping') {
      return reply.code(200).send({ ignored: 'ping' });
    }

    const payloadSha256 = sha256(body);
    const intent = {
      endpointId: endpoint.id,
      externalId: externalIdOf(request, endpoint, payloadSha256),
      signedSha256: signed,
      payloadSha256,
      payloadExcerpt: endpoint.storePayloadExcerpt ? payloadExcerpt(payload) : null,
    };
    const record = () =>
      withTenant(db, tenant, (trx) => recordWebhookDelivery(trx, tenant, { ...intent, now: clock.now() }));
    const recorded = await record().catch((error: unknown) => {
      if (error instanceof ConcurrentDeliveryError) return record();
      throw error;
    });
    if (recorded.payloadSha256 !== payloadSha256) {
      throw new ApiError('idempotency_key_reused', 'this delivery ID was used for another body');
    }

    const { deliveryId } = recorded;
    const owner = { userId: endpoint.ownerUserId, ...tenant };
    const role = await getMembershipRole(db, owner);
    const outcome = await process(deps, request, verified, role, { deliveryId, payload });
    if ('answer' in outcome) {
      nameInLogs(request, reply, { sessionId: outcome.answer.sessionId });
      if (outcome.duplicate) reply.header('yoke-duplicate', 'true');
      return reply.code(202).send(outcome.answer);
    }

    // The sender learns the kind of problem and whether to try again. Names of things inside the
    // organization stay with the delivery, for those who may see it.
    const refuse = (http: number, code: ErrorCode, retryable: boolean) =>
      reply.code(http).send({
        error: { code, message: 'the delivery was not accepted', details: { deliveryId, retryable } },
      });
    if ('refusedBefore' in outcome) {
      reply.header('yoke-duplicate', 'true');
      return refuse(422, outcome.refusedBefore, false);
    }

    const { refusal, status, again } = outcome;
    const { code, message } = refusal;
    refusals.inc({ code });
    const retryable = RETRYABLE.has(code);
    await withTenant(db, tenant, (trx) =>
      finishWebhookDelivery(trx, tenant, deliveryId, {
        status,
        error: { code, message, retryable },
        again,
        now: clock.now(),
      }),
    );
    if (status === 'refused' && !again) {
      await auditUserAction(db, clock, {
        ...owner,
        via: { kind: 'webhook', id: endpoint.id },
        action: 'webhook.refuse',
        target: { type: 'webhook_delivery', id: deliveryId },
        outcome: 'denied',
        detail: { code, retryable },
      });
    }
    const wait = refusal.details?.['retryAfterSeconds'];
    if (typeof wait === 'number') reply.header('retry-after', String(wait));
    return refuse(status === 'failed' ? 500 : retryable ? 429 : 422, code, retryable);
  });
}
