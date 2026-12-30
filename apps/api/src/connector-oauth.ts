import { type ConnectorGrantRef, getConnectorOAuth, type TenantContext, type Trx } from '@yoke/db';
import {
  OAuthError,
  type OAuthGrant,
  oauthOptions,
  type OpenedClient,
  openClient,
  parseGrant,
  revokeGrant,
} from '@yoke/oauth';
import { SecretUnavailableError } from '@yoke/secrets';
import type { FastifyBaseLogger } from 'fastify';
import { auditUserAction, type UserAction } from './audit.ts';
import type { ApiDependencies } from './dependencies.ts';

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config' | 'secrets'>;

/** For everything that a removal does at authorization servers. People wait for it. */
const ENDING_MS = 10_000;
const ENDING_AT_ONCE = 5;

/** A sign-in that is being deleted here and still has to end at its server. */
export interface EndingGrant {
  connectorId: string;
  /** Null when it cannot be read any more. */
  opened: { grant: OAuthGrant; client: OpenedClient } | null;
}

/** Reads sign-ins for `endGrants`. Call it before their secrets are revoked. */
export async function takeGrants(
  { secrets }: Pick<Deps, 'secrets'>,
  trx: Trx,
  ctx: TenantContext,
  grants: readonly Pick<ConnectorGrantRef, 'connectorId' | 'secretId'>[],
): Promise<EndingGrant[]> {
  const ending: EndingGrant[] = [];
  for (const { connectorId, secretId } of grants) {
    const use = { purpose: 'connector_sign_out', userId: ctx.userId, context: { connectorId } };
    try {
      const grant = parseGrant(await secrets.resolve(trx, ctx, secretId, use));
      const stored = grant && (await getConnectorOAuth(trx, ctx, connectorId));
      const client = stored && (await openClient(secrets, trx, ctx, stored, use));
      ending.push({ connectorId, opened: grant && client ? { grant, client } : null });
    } catch (error) {
      if (!(error instanceof SecretUnavailableError)) throw error;
      ending.push({ connectorId, opened: null });
    }
  }
  return ending;
}

/**
 * Ends deleted sign-ins at their servers, as far as those offer that and answer in time. Call it after
 * the transaction that deleted them: what is gone here stays gone whatever happens there.
 */
export async function endGrants(
  { db, clock, config }: Deps,
  who: Pick<UserAction, 'organizationId' | 'userId' | 'via'>,
  grants: readonly EndingGrant[],
  log: FastifyBaseLogger,
): Promise<void> {
  if (grants.length === 0) return;
  const options = oauthOptions({
    allowPrivate: config.YOKE_ALLOW_PRIVATE_CONNECTORS,
    deadlineMs: ENDING_MS,
  });
  const outcomes = new Map<string, { ended: number; notOffered: number; failed: number }>();
  const queue = [...grants];
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { connectorId, opened } = next;
      const outcome = outcomes.get(connectorId) ?? { ended: 0, notOffered: 0, failed: 0 };
      outcomes.set(connectorId, outcome);
      try {
        if (!opened) outcome.failed++;
        else if (await revokeGrant(opened.client, opened.grant, options)) outcome.ended++;
        else outcome.notOffered++;
      } catch (error) {
        if (!(error instanceof OAuthError)) throw error;
        log.warn({ connectorId, problem: error.message }, 'a sign-in could not be ended at its server');
        outcome.failed++;
      }
    }
  };
  await Promise.all(Array.from({ length: ENDING_AT_ONCE }, work));
  for (const [connectorId, detail] of outcomes) {
    await auditUserAction(db, clock, {
      ...who,
      action: 'connector.end_sign_in',
      target: { type: 'connector', id: connectorId },
      outcome: detail.failed > 0 ? 'failed' : 'ok',
      detail,
    });
  }
}
