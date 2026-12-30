import { createHash } from 'node:crypto';
import { beginIdempotent, completeIdempotent, type JsonObject } from '@yoke/db';
import { ApiError } from './errors.ts';
import type { Action, TenantCall } from './tenant.ts';

const VALID_KEY = /^[\x21-\x7e]{1,200}$/;

/**
 * Runs `work` once per `Idempotency-Key`, in the request's transaction. A repeat of the same request
 * gets the stored response. `body` is the parsed body, so formatting does not matter.
 */
export async function idempotent(
  call: TenantCall,
  body: unknown,
  work: () => Promise<JsonObject>,
): Promise<JsonObject> {
  const { request } = call;
  const key = request.headers['idempotency-key'];
  if (key === undefined || key === '') {
    throw new ApiError('idempotency_key_required', 'send an Idempotency-Key header');
  }
  if (typeof key !== 'string' || !VALID_KEY.test(key)) {
    throw new ApiError('validation_failed', 'Idempotency-Key must be 1 to 200 visible ASCII characters');
  }
  const path = request.url.split('?', 1)[0];
  return once(call, { key, request: [request.method, path, body] }, work);
}

async function once(
  { trx, ctx, now }: Action,
  { key, request }: { key: string; request: unknown },
  work: () => Promise<JsonObject>,
): Promise<JsonObject> {
  const requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
  // Two tokens of one user do not know of each other's keys.
  const actor = ctx.via ? `${ctx.via.kind}:${ctx.via.id}` : `user:${ctx.userId}`;
  const id = { actor, key };
  const outcome = await beginIdempotent(trx, ctx, { ...id, requestHash, now });
  switch (outcome.status) {
    case 'replay':
      return outcome.response;
    case 'conflict':
      throw new ApiError('idempotency_key_reused', 'this Idempotency-Key was used for a different request');
    case 'in_progress':
      throw new ApiError('conflict', 'a request with this Idempotency-Key is still running');
    case 'new': {
      const response = await work();
      await completeIdempotent(trx, ctx, { ...id, response });
      return response;
    }
  }
}
