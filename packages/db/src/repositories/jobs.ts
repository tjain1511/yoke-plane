import { type Selectable, sql } from 'kysely';
import type { Db } from '../client.ts';
import type { Database, JsonObject } from '../schema.ts';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId, storableText, toJson } from '../values.ts';

/** Sent when a job is enqueued. The payload is the job's ID. Workers also poll, for delayed jobs. */
export const JOBS_CHANNEL = 'jobs';

export interface Job {
  id: string;
  /** Null for platform work. */
  organizationId: string | null;
  kind: string;
  key: string;
  payload: JsonObject;
  runAt: Date;
  /** How many times it was claimed, this one included. */
  attempts: number;
}

export interface NewJob {
  kind: string;
  /** At most one unfinished job per organization, kind and key. */
  key: string;
  payload: JsonObject;
  runAt: Date;
}

export interface ClaimedJob extends Job {
  workerId: string;
  leasedUntil: Date;
}

type Row = Selectable<Database['jobs']>;

const toJob = (row: Row): Job => ({
  id: row.id,
  organizationId: row.organization_id,
  kind: row.kind,
  key: row.key,
  payload: row.payload,
  runAt: row.run_at,
  attempts: row.attempts,
});

async function announce(db: Db, id: string, row: Row): Promise<{ job: Job; created: boolean }> {
  const created = row.id === id;
  if (created) await sql`select pg_notify(${JOBS_CHANNEL}, ${id})`.execute(db);
  return { job: toJob(row), created };
}

/** Adds a job in the caller's transaction. With an unfinished job under the key, returns that one. */
export async function enqueueJob(
  trx: Trx,
  tenant: TenantScope,
  job: NewJob,
): Promise<{ job: Job; created: boolean }> {
  const id = newId();
  const row = await trx
    .insertInto('jobs')
    .values({
      id,
      organization_id: tenant.organizationId,
      kind: job.kind,
      key: job.key,
      payload: toJson(job.payload),
      run_at: job.runAt,
    })
    // Rewriting the key changes nothing but returns the existing row.
    .onConflict((conflict) =>
      conflict
        .columns(['organization_id', 'kind', 'key'])
        .where('finished_at', 'is', null)
        .doUpdateSet((eb) => ({ key: eb.ref('excluded.key') })),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return announce(trx, id, row);
}

/** `enqueueJob` for platform work that belongs to no organization. */
export async function enqueueSystemJob(db: Db, job: NewJob): Promise<{ job: Job; created: boolean }> {
  const id = newId();
  const { rows } = await sql<Row>`
    select * from enqueue_system_job(${id}, ${job.kind}, ${job.key}, ${toJson(job.payload)}::jsonb, ${job.runAt})
  `.execute(db);
  const [row] = rows;
  if (!row) throw new Error('enqueue_system_job returned no row');
  return announce(db, id, row);
}

/**
 * Leases due jobs of any organization to a worker. No two workers get the same one. A job whose
 * lease ran out is due again, which is how work survives a worker that died.
 */
/** Jobs of one kind, or all others. */
export type JobKindFilter = { only: string } | { except: string };

export async function claimJobs(
  db: Db,
  input: {
    workerId: string;
    now: Date;
    leaseSeconds: number;
    limit: number;
    kinds?: JobKindFilter | undefined;
  },
): Promise<ClaimedJob[]> {
  const { workerId, now, leaseSeconds, limit, kinds } = input;
  const filter = kinds && ('only' in kinds ? sql`, ${kinds.only}, true` : sql`, ${kinds.except}, false`);
  const { rows } = await sql<Row>`
    select * from claim_jobs(${workerId}, ${now}, ${leaseSeconds}, ${limit}${filter ?? sql``})`.execute(db);
  return rows
    .map((row) => ({ ...toJob(row), workerId, leasedUntil: row.leased_until ?? now }))
    .sort((a, b) => a.runAt.getTime() - b.runAt.getTime());
}

const held = async (db: Db, call: ReturnType<typeof sql<{ held: boolean }>>): Promise<boolean> =>
  (await call.execute(db)).rows[0]?.held ?? false;

/** For work longer than the lease. False means another worker may have the job: stop. */
export const renewJobLease = (db: Db, job: ClaimedJob, leasedUntil: Date): Promise<boolean> =>
  held(db, sql`select renew_job_lease(${job.id}, ${job.workerId}, ${job.attempts}, ${leasedUntil}) as held`);

/**
 * Finishes a job. False means the lease was lost. Pass a transaction to finish it together with its
 * effects, and roll back on false.
 */
export const completeJob = (db: Db, job: ClaimedJob, now: Date): Promise<boolean> =>
  held(db, sql`select complete_job(${job.id}, ${job.workerId}, ${job.attempts}, ${now}) as held`);

export type FailedJob = { status: 'retry'; runAt: Date } | { status: 'gave_up' } | { status: 'lease_lost' };

/** Schedules another attempt, or gives the job up after `maxAttempts`. `error` must hold no secret. */
export async function failJob(
  db: Db,
  job: ClaimedJob,
  { error, now, maxAttempts = 10 }: { error: string; now: Date; maxAttempts?: number },
): Promise<FailedJob> {
  const runAt =
    job.attempts < maxAttempts ? new Date(now.getTime() + retryDelaySeconds(job.attempts) * 1000) : null;
  const wasHeld = await held(
    db,
    sql`select fail_job(
      ${job.id}, ${job.workerId}, ${job.attempts}, ${storableText(error)}, ${now}, ${runAt}
    ) as held`,
  );
  if (!wasHeld) return { status: 'lease_lost' };
  return runAt ? { status: 'retry', runAt } : { status: 'gave_up' };
}

/**
 * Hands a job back because it has to wait, not because it failed: the attempt does not count.
 * False means the lease was lost.
 */
export const deferJob = (
  db: Db,
  job: ClaimedJob,
  { reason, runAt }: { reason: string; runAt: Date },
): Promise<boolean> =>
  held(
    db,
    sql`select defer_job(
      ${job.id}, ${job.workerId}, ${job.attempts}, ${storableText(reason)}, ${runAt}
    ) as held`,
  );

/** 5 seconds after the first attempt, doubling up to 10 minutes. */
export const retryDelaySeconds = (attempts: number): number => Math.min(5 * 2 ** (attempts - 1), 600);
