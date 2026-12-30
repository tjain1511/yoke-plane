import {
  claimJobs,
  type ClaimedJob,
  completeJob,
  type Db,
  deferJob,
  failJob,
  type JobKindFilter,
  renewJobLease,
} from '@yoke/db';
import type { Clock } from '@yoke/domain';
import type { Logger } from 'pino';
import { z } from 'zod';
import { inLogContext } from '../logging.ts';
import { jobDuration } from '../metrics.ts';

/** `defer` runs the job again later without counting an attempt: it waits for something. */
export type JobOutcome = { status: 'done' } | { status: 'defer'; runAt: Date; reason: string };
export const DONE: JobOutcome = { status: 'done' };

export interface JobHandler {
  /** Must be safe to repeat, also while an earlier run still goes on: a lease can expire. */
  run: (job: ClaimedJob) => Promise<JobOutcome>;
  /** `Infinity` for work that must not be abandoned. */
  maxAttempts: number;
  /** Leaves things in order when the last attempt failed. If this fails, the job is retried. */
  onGiveUp?: (job: ClaimedJob, error: string) => Promise<void>;
}

export interface JobRunnerOptions {
  db: Db;
  clock: Clock;
  log: Logger;
  workerId: string;
  handlers: Readonly<Record<string, JobHandler>>;
  concurrency: number;
  leaseSeconds: number;
  /** Which jobs this runner takes. All of them by default. */
  kinds?: JobKindFilter;
  /** A handler finished, so another job can start. */
  onIdleSlot?: () => void;
}

const describe = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

const Subject = z.object({
  requestId: z.uuid().optional().catch(undefined),
  sessionId: z.uuid().optional().catch(undefined),
  turnId: z.uuid().optional().catch(undefined),
  machineId: z.uuid().optional().catch(undefined),
});

/** What every line about a job names. */
const describeJob = ({ id, kind, key, attempts, organizationId, payload }: ClaimedJob) => ({
  job: id,
  kind,
  key,
  attempt: attempts,
  ...(organizationId !== null && { organizationId }),
  ...Subject.parse(payload),
});

/** Claims due jobs and runs their handlers, at most `concurrency` at a time. */
export class JobRunner {
  readonly #options: JobRunnerOptions;
  readonly #running = new Map<ClaimedJob, Promise<void>>();
  #stopping = false;

  constructor(options: JobRunnerOptions) {
    this.#options = options;
  }

  /** Starts as many due jobs as fit, without waiting for them, and returns how many. */
  async tick(): Promise<number> {
    const { db, clock, workerId, concurrency, leaseSeconds, kinds } = this.#options;
    const limit = concurrency - this.#running.size;
    if (this.#stopping || limit <= 0) return 0;
    const jobs = await claimJobs(db, { workerId, now: clock.now(), leaseSeconds, limit, kinds });
    for (const job of jobs) {
      const run = this.#execute(job).finally(() => {
        this.#running.delete(job);
        this.#options.onIdleSlot?.();
      });
      this.#running.set(job, run);
    }
    return jobs.length;
  }

  /** Waits for the jobs in progress. */
  async settled(): Promise<void> {
    await Promise.all(this.#running.values());
  }

  /** Stops claiming, gives handlers `limitMs` to finish, and hands back the jobs that did not. */
  async stop(limitMs: number): Promise<void> {
    this.#stopping = true;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, limitMs);
    });
    await Promise.race([this.settled(), limit]);
    clearTimeout(timer);
    const { db, clock } = this.#options;
    await Promise.all(
      [...this.#running.keys()].map((job) =>
        deferJob(db, job, { reason: 'the worker stopped', runAt: clock.now() }),
      ),
    );
  }

  /** Never rejects. */
  async #execute(job: ClaimedJob): Promise<void> {
    const { db, clock, leaseSeconds } = this.#options;
    const log = this.#options.log.child(describeJob(job));
    const renew = setInterval(
      () => {
        const until = new Date(clock.now().getTime() + leaseSeconds * 1000);
        renewJobLease(db, job, until).then(
          (held) => {
            if (!held) log.warn('job lease lost');
          },
          (error: unknown) => {
            log.warn({ err: error }, 'could not renew a job lease');
          },
        );
      },
      (leaseSeconds * 1000) / 3,
    );
    try {
      const held = await this.#runOnce(job, log);
      if (!held) log.warn('finished a job whose lease was lost');
    } catch (error) {
      // The database is unreachable. The lease runs out and the job is repeated.
      log.error({ err: error }, 'could not record the result of a job');
    } finally {
      clearInterval(renew);
    }
  }

  /** False when the lease was lost before the result was recorded. */
  async #runOnce(job: ClaimedJob, log: Logger): Promise<boolean> {
    const { db, clock, handlers } = this.#options;
    const startedAt = performance.now();
    const measure = (outcome: string): number => {
      const seconds = (performance.now() - startedAt) / 1000;
      // Kinds come from the database. Only those that exist become labels.
      jobDuration.observe({ kind: handler ? job.kind : 'unknown', outcome }, seconds);
      return seconds;
    };
    const handler = Object.hasOwn(handlers, job.kind) ? handlers[job.kind] : undefined;
    try {
      if (!handler) throw new Error(`no handler for job kind "${job.kind}"`);
      const outcome = await inLogContext(describeJob(job), () => handler.run(job));
      const held =
        outcome.status === 'defer'
          ? await deferJob(db, job, outcome)
          : await completeJob(db, job, clock.now());
      const seconds = measure(held ? outcome.status : 'lease_lost');
      log.info({ outcome: outcome.status, seconds }, 'job ended');
      return held;
    } catch (error) {
      log.warn({ err: error }, 'job failed');
      let reason = describe(error);
      let maxAttempts = handler?.maxAttempts ?? 1;
      if (job.attempts >= maxAttempts && handler?.onGiveUp) {
        try {
          const { onGiveUp } = handler;
          const message = error instanceof Error ? error.message : String(error);
          await inLogContext(describeJob(job), () => onGiveUp(job, message));
        } catch (giveUpError) {
          log.error({ err: giveUpError }, 'could not clean up after a failed job');
          reason += `; then ${describe(giveUpError)}`;
          maxAttempts = Infinity;
        }
      }
      const result = await failJob(db, job, { error: reason, now: clock.now(), maxAttempts });
      measure(result.status === 'gave_up' ? 'given_up' : result.status === 'retry' ? 'failed' : 'lease_lost');
      if (result.status === 'gave_up') log.error({ reason }, 'job given up');
      return result.status !== 'lease_lost';
    }
  }
}
