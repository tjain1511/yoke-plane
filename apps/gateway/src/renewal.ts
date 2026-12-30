import {
  appendAudit,
  forgetRegisteredClient,
  getConnectorOAuth,
  lockConnectorGrant,
  markSignInRequired,
  type TenantScope,
  type Trx,
  withTenant,
} from '@yoke/db';
import { OAuthError, oauthOptions, openClient, parseGrant, refreshGrant } from '@yoke/oauth';
import { SecretUnavailableError } from '@yoke/secrets';
import type { CredentialRef } from './access.ts';
import type { Gateway } from './dependencies.ts';
import { UpstreamError } from './upstream/errors.ts';
import type { UpstreamTarget } from './upstream/pool.ts';

/** A sign-in whose access token does not work any more, in the version that was used. */
export interface ExpiredGrant {
  connectorId: string;
  userId: string;
  credential: CredentialRef;
}

export type RenewalDeps = Pick<Gateway, 'db' | 'clock' | 'secrets' | 'config' | 'log' | 'renewals'>;

/** `problem` is set when the server could not be asked. Whatever else happened is stored. */
export interface Renewal {
  problem?: string;
}

/** A database connection is held for this long at most. */
const RENEWAL_MS = 10_000;
/** Fewer than there are connections to the database, so that renewals never use all of them. */
const AT_ONCE = 4;

/** The renewals that run in this process: one for each version of a sign-in, and a few at a time. */
export class Renewals {
  readonly #running = new Map<string, Promise<Renewal>>();
  readonly #waiting: (() => void)[] = [];
  #free = AT_ONCE;

  /** Joins the renewal with this key, or starts it. */
  run(key: string, work: () => Promise<Renewal>): Promise<Renewal> {
    const running = this.#running.get(key);
    if (running) return running;
    const started = this.#inTurn(work).finally(() => this.#running.delete(key));
    this.#running.set(key, started);
    return started;
  }

  async #inTurn(work: () => Promise<Renewal>): Promise<Renewal> {
    if (this.#free > 0) this.#free--;
    else await new Promise<void>((resolve) => this.#waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = this.#waiting.shift();
      // The place goes straight to the next one.
      if (next) next();
      else this.#free++;
    }
  }
}

/** What to renew when a connector refused the token of a sign-in. Undefined for any other failure. */
export function refusedGrant(
  { connector, userId, credential }: UpstreamTarget,
  error: unknown,
): ExpiredGrant | undefined {
  if (!(error instanceof UpstreamError) || !error.unauthorized) return undefined;
  if (connector.auth !== 'oauth' || !credential) return undefined;
  return { connectorId: connector.id, userId, credential };
}

/**
 * Gets a new access token, unless somebody else did since `expired` was read. A refresh token often
 * works once, and using it twice ends the sign-in. So the row of the credential stays locked from
 * reading the token to storing the next one, across every gateway.
 *
 * Decide again afterwards: the sign-in may work now, or be marked as ended.
 */
export function renewGrant(deps: RenewalDeps, tenant: TenantScope, expired: ExpiredGrant): Promise<Renewal> {
  const { id, version } = expired.credential;
  const { organizationId } = tenant;
  return deps.renewals.run(`${id}:${String(version)}`, () =>
    withTenant(deps.db, { organizationId }, (trx) => renew(deps, trx, { organizationId }, expired)),
  );
}

async function renew(
  { clock, secrets, config, log }: RenewalDeps,
  trx: Trx,
  tenant: TenantScope,
  { connectorId, userId, credential: { id: credentialId, version } }: ExpiredGrant,
): Promise<Renewal> {
  const current = await lockConnectorGrant(trx, tenant, credentialId);
  if (!current || current.signInRequired || current.version !== version) return {};
  const audit = (outcome: 'ok' | 'failed', detail: Record<string, unknown>) =>
    appendAudit(trx, tenant, {
      at: clock.now(),
      actorUserId: null,
      actorKind: 'system',
      action: 'connector.renew_sign_in',
      targetType: 'connector',
      targetId: connectorId,
      outcome,
      detail: { userId, ...detail },
    });
  const ended = async (reason: string): Promise<Renewal> => {
    await markSignInRequired(trx, tenant, { credentialId, at: clock.now() });
    await audit('failed', { reason, signInRequired: true });
    log.warn({ connectorId, credentialId, reason }, 'a sign-in to a connector has ended');
    return {};
  };

  const use = { purpose: 'connector_renewal', userId, context: { connectorId } };
  try {
    const grant = parseGrant(await secrets.resolve(trx, tenant, current.secretId, use));
    const stored = await getConnectorOAuth(trx, tenant, connectorId);
    const opened = stored && (await openClient(secrets, trx, tenant, stored, use));
    if (!grant || !opened) return await ended('not_configured');
    const options = oauthOptions({
      allowPrivate: config.YOKE_ALLOW_PRIVATE_CONNECTORS,
      deadlineMs: RENEWAL_MS,
    });
    const renewed = await refreshGrant({ ...opened, now: clock.now() }, grant, options);
    await secrets.rotate(trx, tenant, current.secretId, JSON.stringify(renewed));
    await audit('ok', { scopes: renewed.scopes });
    return {};
  } catch (error) {
    if (error instanceof SecretUnavailableError) return ended('credential_unreadable');
    if (!(error instanceof OAuthError)) throw error;
    if (error.failure === 'unreachable') {
      await audit('failed', { reason: error.failure });
      return { problem: `the sign-in could not be renewed: ${error.message}` };
    }
    if (error.failure === 'client_refused') await forgetClient();
    return ended(error.failure);
  }

  /** The server lost a client that the platform registered. The next sign-in registers again. */
  async function forgetClient(): Promise<void> {
    const clientId = (await getConnectorOAuth(trx, tenant, connectorId))?.client?.clientId;
    if (clientId === undefined) return;
    const secretId = await forgetRegisteredClient(trx, tenant, { connectorId, clientId });
    if (secretId !== null) await secrets.revoke(trx, tenant, secretId);
  }
}
