import { sql } from 'kysely';
import type { TenantScope, Trx } from '../tenancy.ts';

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Takes one from a bucket that holds `perMinute` and fills up again at that rate. The bucket is a row
 * that all replicas share. Commit it on its own: the row is locked until then.
 */
export async function takeRateLimit(
  trx: Trx,
  tenant: TenantScope,
  { bucket, perMinute, now }: { bucket: string; perMinute: number; now: Date },
): Promise<RateLimitResult> {
  // Services do not share a clock, so time may seem to go back between two requests.
  const filled = sql<number>`least(${perMinute}::float8, r.tokens
    + greatest(0, extract(epoch from ${now}::timestamptz - r.updated_at)::float8) * ${perMinute}::float8 / 60)`;
  const { rows } = await sql<{ allowed: boolean; tokens: number }>`
    insert into rate_limits as r (organization_id, bucket, tokens, allowed, updated_at)
    values (${tenant.organizationId}, ${bucket}, ${perMinute}::float8 - 1, true, ${now})
    on conflict (organization_id, bucket) do update set
      allowed = ${filled} >= 1,
      tokens = ${filled} - case when ${filled} >= 1 then 1 else 0 end,
      updated_at = greatest(r.updated_at, ${now}::timestamptz)
    returning allowed, tokens`.execute(trx);
  const [row] = rows;
  if (!row) throw new Error('the rate limit returned no row');
  if (row.allowed) return { allowed: true };
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(((1 - row.tokens) * 60) / perMinute)) };
}
