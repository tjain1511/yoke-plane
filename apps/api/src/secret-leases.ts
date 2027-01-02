import {
  appendAudit,
  claimSecretLeases,
  endSecretLease,
  getOpenSecretLease,
  type SecretLease,
  type SecretLeaseRef,
  withTenant,
} from '@yoke/db';
import { SecretUnavailableError } from '@yoke/secrets';
import { SourceError, StoredEndings } from '@yoke/secrets/sources';
import type { FastifyBaseLogger } from 'fastify';
import type { ApiDependencies } from './dependencies.ts';
import type { SourceReader } from './source-reader.ts';

const BATCH = 50;
/** Longer than ending one takes. */
const RETRY_MS = 60_000;
/** After that it is left to end by itself. */
const MAX_ATTEMPTS = 10;

const holderOf = ({ sessionId, turnId, machineId }: SecretLease): Record<string, string> => ({
  sessionId,
  ...(turnId !== null && { turnId }),
  ...(machineId !== null && { machineId }),
});

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'secrets' | 'timings'> & { sources: SourceReader };

/**
 * Ends the credentials that sources made for a turn or a machine, once that is over or an admin turned the
 * source off. It looks for them in the database, so it does not matter which process ran the turn or if one died.
 */
export class SecretLeases {
  readonly #deps: Deps;
  readonly #log: FastifyBaseLogger;
  #timer: NodeJS.Timeout | undefined;
  #running: Promise<void> | undefined;
  #again = false;

  constructor(deps: Deps, log: FastifyBaseLogger) {
    this.#deps = deps;
    this.#log = log;
  }

  start(): void {
    this.#timer = setInterval(() => {
      this.wake();
    }, this.#deps.timings.leaseSweepMs);
  }

  /** Something may be due now. */
  wake(): void {
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = this.sweep()
      .catch((error: unknown) => {
        this.#log.warn({ err: error }, 'could not look for credentials that should end');
      })
      .finally(() => {
        this.#running = undefined;
        if (!this.#again) return;
        this.#again = false;
        this.wake();
      });
  }

  async close(): Promise<void> {
    clearInterval(this.#timer);
    this.#again = false;
    await this.#running;
  }

  async sweep(): Promise<void> {
    const { db, clock } = this.#deps;
    const now = clock.now();
    const retryAt = new Date(now.getTime() + RETRY_MS);
    const due = await claimSecretLeases(db, { now, retryAt, limit: BATCH });
    await Promise.all(
      due.map((ref) =>
        this.#end(ref).catch((error: unknown) => {
          this.#log.warn({ err: error, leaseId: ref.id }, 'could not end a credential');
        }),
      ),
    );
  }

  async #end({ id, organizationId }: SecretLeaseRef): Promise<void> {
    const { db, clock, secrets, sources } = this.#deps;
    const tenant = { organizationId };
    const found = await withTenant(db, tenant, async (trx) => {
      const lease = await getOpenSecretLease(trx, tenant, id);
      if (!lease) return undefined;
      if (lease.expiresAt && lease.expiresAt <= clock.now()) return { lease, value: null };
      const context = { secretSourceId: lease.sourceId, ...holderOf(lease) };
      try {
        const use = { purpose: 'secret_source.end', context, repeated: lease.attempts > 1 };
        return { lease, value: await secrets.resolve(trx, tenant, lease.secretId, use) };
      } catch (error) {
        if (!(error instanceof SecretUnavailableError)) throw error;
        return { lease, value: undefined };
      }
    });
    if (!found) return;
    const { lease, value } = found;
    let outcome: 'revoked' | 'expired' | 'failed' = value === null ? 'expired' : 'failed';
    if (typeof value === 'string') {
      try {
        const ended = await sources.end(StoredEndings.parse(JSON.parse(value)));
        outcome = ended ? 'revoked' : 'failed';
      } catch (error) {
        if (!(error instanceof SourceError)) throw error;
        if (lease.attempts < MAX_ATTEMPTS) return;
      }
    }
    await withTenant(db, tenant, async (trx) => {
      const now = clock.now();
      if (!(await endSecretLease(trx, tenant, { id, outcome, now }))) return;
      await secrets.revoke(trx, tenant, lease.secretId);
      const { sourceId } = lease;
      await appendAudit(trx, tenant, {
        at: now,
        actorUserId: null,
        actorKind: 'system',
        action: 'secret_source.end',
        targetType: 'secret_source',
        targetId: sourceId,
        outcome: outcome === 'failed' ? 'failed' : 'ok',
        detail: { ...holderOf(lease), how: outcome },
      });
    });
  }
}
