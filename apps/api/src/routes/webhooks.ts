import {
  type CreatedWebhookEndpoint,
  CreateWebhookEndpoint,
  DeliveryListQuery,
  type HarnessKind,
  Id,
  RotateWebhookSecret,
  UpdateWebhookEndpoint,
  type WebhookEndpointView,
} from '@yoke/contracts';
import {
  createWebhookEndpoint,
  getHarnessAccount,
  getProject,
  listAccountPools,
  listConnectors,
  listUserRefs,
  listWebhookDeliveries,
  listWebhookEndpoints,
  lockWebhookEndpoint,
  shareProviderProfile,
  updateWebhookEndpoint,
  type WebhookEndpoint,
} from '@yoke/db';
import { templateProblem } from '@yoke/domain';
import { newSigningSecret } from '@yoke/secrets';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import { comesWithPlugin } from '../connectors.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { chooseRepository } from '../git-repositories.ts';
import { requiresAccount } from '../harness-accounts.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { requirePermission, stayMember, type TenantCall, type TenantRoutes } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { loadSettings, requireOffered } from '../settings.ts';

const EndpointParams = z.object({ endpointId: Id });
type Deps = Pick<ApiDependencies, 'config' | 'secrets'>;
const DELIVERY_HEADERS = { yoke_v1: 'yoke-delivery-id', github: 'x-github-delivery' } as const;

export const webhookPath = (endpointId: string): string => `/hooks/v1/${endpointId}`;

const invalid = (path: string, message: string) =>
  new ApiError('validation_failed', 'the request is not valid', {
    details: { fields: [{ path, message }] },
  });

/** What names other things, whether it is new or changed. The caller must be able to use all of it. */
async function checkConfig(
  call: TenantCall,
  config: Deps['config'],
  input: Pick<
    WebhookEndpoint,
    | 'harness'
    | 'harnessAccountId'
    | 'harnessAccountPoolId'
    | 'providerProfileId'
    | 'connectorIds'
    | 'repository'
    | 'promptTemplate'
    | 'mode'
    | 'conversationKeyPath'
  > & { projectId: string; ownerUserId: string },
): Promise<void> {
  const { trx, ctx } = call;
  const problem = templateProblem(input.promptTemplate);
  if (problem !== null) throw invalid('promptTemplate', problem);
  if (input.mode === 'message_to_session_by_key' && input.conversationKeyPath === null) {
    throw invalid('conversationKeyPath', 'needed for this mode');
  }
  const { harness, harnessAccountId, harnessAccountPoolId } = input;
  if (harnessAccountId !== null && harnessAccountPoolId !== null) {
    throw invalid('harnessAccountPoolId', 'name an account or a pool, not both');
  }
  const forHarness = (kind: HarnessKind, path: string) => {
    if (kind !== harness) throw invalid(path, `is for the ${kind} harness`);
  };
  if (harnessAccountId !== null) {
    const account = await getHarnessAccount(trx, ctx, harnessAccountId);
    // A personal account is for its person, and nobody is there when a webhook arrives.
    if (account?.ownerUserId !== null || account.revokedAt) throw notFound('harness account');
    forHarness(account.harness, 'harnessAccountId');
  } else if (harnessAccountPoolId !== null) {
    const [pool] = await listAccountPools(trx, ctx, { id: harnessAccountPoolId });
    if (!pool) throw notFound('account pool');
    forHarness(pool.harness, 'harnessAccountPoolId');
  } else if (requiresAccount(config, harness)) {
    throw new ApiError('harness_account_required', `name an account or a pool for the ${harness} harness`);
  }
  const { providerProfileId } = input;
  // Until the webhook is written, the profile cannot be deleted.
  if (providerProfileId !== null && !(await shareProviderProfile(trx, ctx, providerProfileId))) {
    throw notFound('provider profile');
  }
  const connectors = new Map((await listConnectors(trx, ctx)).map((connector) => [connector.id, connector]));
  for (const id of input.connectorIds) {
    const connector = connectors.get(id);
    if (!connector) throw notFound('connector');
    if (connector.plugin) throw comesWithPlugin(connector.plugin.name);
  }
  if (input.repository) {
    // Its sessions are the owner's, whoever changes the webhook.
    const { projectId, ownerUserId: userId } = input;
    const settings = await loadSettings(trx, ctx, config, { projectId, userId });
    await chooseRepository({ ...call, ctx: { ...ctx, userId } }, config, settings, input.repository);
  }
}

async function endpointOf(call: TenantCall): Promise<WebhookEndpoint> {
  requirePermission(call, 'automation.manage');
  const { endpointId } = parse(EndpointParams, call.request.params);
  await lockWebhookEndpoint(call.trx, call.ctx, endpointId);
  const [endpoint] = await listWebhookEndpoints(call.trx, call.ctx, { id: endpointId });
  if (!endpoint) throw notFound('webhook');
  return endpoint;
}

async function viewsOf(
  { trx, ctx, now }: TenantCall,
  endpoints: readonly WebhookEndpoint[],
): Promise<WebhookEndpointView[]> {
  const people = await listUserRefs(
    trx,
    ctx,
    endpoints.map(({ ownerUserId }) => ownerUserId),
  );
  return endpoints.map(
    ({ ownerUserId, secretId: _secret, previousSecretId: _previous, previousSecretUntil, ...endpoint }) => ({
      ...endpoint,
      path: webhookPath(endpoint.id),
      owner: people.get(ownerUserId) ?? null,
      previousSecretUntil:
        previousSecretUntil && previousSecretUntil > now ? previousSecretUntil.toISOString() : null,
      createdAt: endpoint.createdAt.toISOString(),
    }),
  );
}
async function viewOf(call: TenantCall, endpoint: WebhookEndpoint): Promise<WebhookEndpointView> {
  const [view] = await viewsOf(call, [endpoint]);
  if (!view) throw new Error('an endpoint has no view');
  return view;
}

const audit = (call: TenantCall, action: string, endpointId: string, detail: Record<string, unknown>) =>
  appendUserAction(
    call.trx,
    { ...call.ctx, action: `webhook.${action}`, target: { type: 'webhook', id: endpointId }, detail },
    call.now,
  );

/**
 * Inbound webhooks. Creating and rotating take no `Idempotency-Key`, because its record would hold the
 * signing secret.
 */
export function registerWebhookRoutes(app: FastifyInstance, tenant: TenantRoutes, deps: Deps): void {
  const { config, secrets } = deps;
  const store = ({ trx, ctx }: TenantCall, name: string, value: string) =>
    secrets.put(trx, ctx, { kind: 'webhook.signing', name, value });

  app.get(
    '/webhooks',
    tenant(async (call) => {
      requirePermission(call, 'automation.manage');
      return {
        items: await viewsOf(call, await listWebhookEndpoints(call.trx, call.ctx)),
        nextCursor: null,
      };
    }),
  );

  app.get(
    '/webhooks/:endpointId',
    tenant(async (call) => viewOf(call, await endpointOf(call))),
  );

  app.post(
    '/webhooks',
    tenant(async (call): Promise<CreatedWebhookEndpoint> => {
      const { trx, ctx, now } = call;
      requirePermission(call, 'automation.manage');
      await stayMember(call);
      const { secret = newSigningSecret(), ...input } = parse(CreateWebhookEndpoint, call.request.body);
      requireOffered(config, input.harness);
      if (!(await getProject(trx, ctx, input.projectId))) throw notFound('project');
      await checkConfig(call, config, { ...input, ownerUserId: ctx.userId });
      const endpoint = await createWebhookEndpoint(trx, ctx, {
        ...input,
        deliveryIdHeader: input.deliveryIdHeader ?? DELIVERY_HEADERS[input.signatureScheme],
        secretId: await store(call, input.name, secret),
        now,
      });
      const { projectId, harness, mode, signatureScheme } = endpoint;
      await audit(call, 'create', endpoint.id, { projectId, harness, mode, signatureScheme });
      call.reply.code(201);
      return { ...(await viewOf(call, endpoint)), secret };
    }),
  );

  app.patch(
    '/webhooks/:endpointId',
    tenant(async (call) => {
      const before = await endpointOf(call);
      const patch = parse(UpdateWebhookEndpoint, call.request.body);
      const wanted = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
      await checkConfig(call, config, { ...before, ...wanted });
      const endpoint = await updateWebhookEndpoint(call.trx, call.ctx, before.id, patch);
      await audit(call, 'update', endpoint.id, { changed: Object.keys(wanted) });
      return viewOf(call, endpoint);
    }),
  );

  app.post(
    '/webhooks/:endpointId/rotate-secret',
    tenant(async (call): Promise<CreatedWebhookEndpoint> => {
      const { trx, ctx, now } = call;
      const before = await endpointOf(call);
      const { secret = newSigningSecret(), overlapSeconds } = parse(RotateWebhookSecret, call.request.body);
      const keep = overlapSeconds > 0;
      const endpoint = await updateWebhookEndpoint(trx, ctx, before.id, {
        secrets: {
          secretId: await store(call, before.name, secret),
          previousSecretId: keep ? before.secretId : null,
          previousSecretUntil: keep ? new Date(now.getTime() + overlapSeconds * 1000) : null,
        },
      });
      if (!keep) await secrets.revoke(trx, ctx, before.secretId);
      if (before.previousSecretId !== null) await secrets.revoke(trx, ctx, before.previousSecretId);
      await audit(call, 'rotate_secret', endpoint.id, { overlapSeconds });
      return { ...(await viewOf(call, endpoint)), secret };
    }),
  );

  // Its sessions go on, and its deliveries stay in the audit log.
  app.delete(
    '/webhooks/:endpointId',
    tenant(async (call) => {
      const endpoint = await endpointOf(call);
      await updateWebhookEndpoint(call.trx, call.ctx, endpoint.id, { removedAt: call.now });
      await secrets.revoke(call.trx, call.ctx, endpoint.secretId);
      if (endpoint.previousSecretId !== null) {
        await secrets.revoke(call.trx, call.ctx, endpoint.previousSecretId);
      }
      await audit(call, 'remove', endpoint.id, {});
      call.reply.code(204);
      return undefined;
    }),
  );

  app.get(
    '/webhooks/:endpointId/deliveries',
    tenant(async (call) => {
      const { cursor, limit } = parse(DeliveryListQuery, call.request.query);
      const { id: endpointId } = await endpointOf(call);
      return listWebhookDeliveries(call.trx, call.ctx, { endpointId, cursor, limit });
    }),
  );
}
