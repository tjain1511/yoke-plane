import type { JsonObject } from '../schema.ts';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId, toJson } from '../values.ts';

export interface IdempotencyKey {
  /** Who sent the key, so two callers may use the same one. */
  actor: string;
  key: string;
}

export type IdempotencyOutcome =
  /** Do the work, then call `completeIdempotent` in the same transaction. */
  | { status: 'new' }
  | { status: 'replay'; response: JsonObject }
  /** The key was used for a different request. */
  | { status: 'conflict' }
  /** Claimed by a transaction that committed without a response. */
  | { status: 'in_progress' };

/**
 * Claims a key. Call it first in the transaction that does the work: a concurrent request with the
 * same key then waits, and either replays the response or, after a rollback, does the work itself.
 */
export async function beginIdempotent(
  trx: Trx,
  tenant: TenantScope,
  input: IdempotencyKey & { requestHash: string; now: Date; ttlSeconds?: number },
): Promise<IdempotencyOutcome> {
  const claim = {
    request_hash: input.requestHash,
    response: null,
    created_at: input.now,
    expires_at: new Date(input.now.getTime() + (input.ttlSeconds ?? 86_400) * 1000),
  };
  const claimed = await trx
    .insertInto('idempotency_keys')
    .values({
      id: newId(),
      organization_id: tenant.organizationId,
      actor: input.actor,
      key: input.key,
      ...claim,
    })
    .onConflict((conflict) =>
      conflict
        .columns(['organization_id', 'actor', 'key'])
        .doUpdateSet(claim)
        .where('idempotency_keys.expires_at', '<=', input.now),
    )
    .returning('id')
    .executeTakeFirst();
  if (claimed) return { status: 'new' };

  const existing = await trx
    .selectFrom('idempotency_keys')
    .select(['request_hash', 'response'])
    .where('organization_id', '=', tenant.organizationId)
    .where('actor', '=', input.actor)
    .where('key', '=', input.key)
    .executeTakeFirstOrThrow();
  if (existing.request_hash !== input.requestHash) return { status: 'conflict' };
  return existing.response ? { status: 'replay', response: existing.response } : { status: 'in_progress' };
}

/** Stores what later requests with the key get back. */
export async function completeIdempotent(
  trx: Trx,
  tenant: TenantScope,
  { actor, key, response }: IdempotencyKey & { response: JsonObject },
): Promise<void> {
  await trx
    .updateTable('idempotency_keys')
    .set({ response: toJson(response) })
    .where('organization_id', '=', tenant.organizationId)
    .where('actor', '=', actor)
    .where('key', '=', key)
    .execute();
}
