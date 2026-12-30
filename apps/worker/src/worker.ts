import { randomUUID } from 'node:crypto';
import {
  ensurePartitions,
  EVENT_DELIVERY_JOB,
  listenForJobs,
  purgeDeliveries,
  purgeUnsentUploads,
  withAdvisoryLock,
} from '@yoke/db';
import { rewrapAll } from '@yoke/secrets';
import { expireApprovals } from './controller/approvals.ts';
import { clockTick } from './controller/clock.ts';
import type { ControllerDeps } from './controller/deps.ts';
import { Reconciler } from './controller/reconciler.ts';
import { createHandlers } from './jobs/handlers.ts';
import { JobRunner } from './jobs/runner.ts';
import { type LoopHealth, startLoop } from './loop.ts';

export interface WorkerOptions {
  deps: ControllerDeps;
  /** For the connection that listens for new jobs. */
  databaseUrl: string;
  jobs: { concurrency: number; deliveryConcurrency: number; leaseSeconds: number; pollSeconds: number };
  clockIntervalSeconds: number;
  reconcileIntervalSeconds: number;
}

export interface Worker {
  health: () => Record<string, LoopHealth>;
  stop: () => Promise<void>;
}

const DAY_SECONDS = 86_400;
const HOUR_SECONDS = 3_600;
/** How long deliveries of webhooks and events are listed, and duplicates of webhooks recognised. */
const DELIVERY_DAYS = 30;
/** Leaves room within the shutdown limit of `closeOnSignal` to hand unfinished jobs back. */
const JOB_GRACE_MS = 5_000;

/** Starts the job runner and the loops. Any number of workers may run against one database. */
export function startWorker(options: WorkerOptions): Worker {
  const { deps, jobs } = options;
  const { db, log } = deps;

  const loop = (name: string, intervalSeconds: number, tick: () => Promise<unknown>) =>
    startLoop({
      intervalMs: intervalSeconds * 1000,
      tick,
      onError: (error) => {
        log.error({ err: error, loop: name }, 'loop failed');
      },
    });
  /** For work that several workers must not do at the same time. */
  const singleton = (name: string, intervalSeconds: number, tick: () => Promise<void>) =>
    loop(name, intervalSeconds, () => withAdvisoryLock(db, `yoke.worker.${name}`, tick));

  const common = {
    db,
    clock: deps.clock,
    log,
    handlers: createHandlers(deps),
    leaseSeconds: jobs.leaseSeconds,
  };
  const runner = new JobRunner({
    ...common,
    workerId: randomUUID(),
    kinds: { except: EVENT_DELIVERY_JOB },
    concurrency: jobs.concurrency,
    onIdleSlot: () => {
      loops.jobs.wake();
    },
  });
  // Slow receivers must not keep turns and machines waiting.
  const deliveryRunner = new JobRunner({
    ...common,
    workerId: randomUUID(),
    kinds: { only: EVENT_DELIVERY_JOB },
    concurrency: jobs.deliveryConcurrency,
    onIdleSlot: () => {
      loops.deliveries.wake();
    },
  });
  const reconciler = new Reconciler(deps);

  const loops = {
    jobs: loop('jobs', jobs.pollSeconds, () => runner.tick()),
    deliveries: loop('deliveries', jobs.pollSeconds, () => deliveryRunner.tick()),
    clock: singleton('clock', options.clockIntervalSeconds, () => clockTick(deps)),
    approvals: singleton('approvals', options.clockIntervalSeconds, () => expireApprovals(deps)),
    reconciler: singleton('reconciler', options.reconcileIntervalSeconds, () => reconciler.tick()),
    partitions: singleton('partitions', DAY_SECONDS, async () => {
      const created = await ensurePartitions(db);
      if (created.length > 0) log.info({ created }, 'created partitions');
    }),
    purge: singleton('purge', DAY_SECONDS, async () => {
      const before = new Date(deps.clock.now().getTime() - DELIVERY_DAYS * DAY_SECONDS * 1000);
      const purged = await purgeDeliveries(db, before);
      if (purged > 0) log.info({ purged }, 'forgot old deliveries');
    }),
    // Images that somebody uploaded for a message and then did not send. A day leaves time to think.
    uploads: singleton('uploads', HOUR_SECONDS, async () => {
      const before = new Date(deps.clock.now().getTime() - DAY_SECONDS * 1000);
      const purged = await purgeUnsentUploads(db, before);
      if (purged > 0) log.info({ purged }, 'deleted images that were never sent');
    }),
    // Finishes a change of the key-encryption key, soon after the restart that brought it.
    secrets: singleton('secrets', DAY_SECONDS, async () => {
      const { rewrapped, unreadable } = await rewrapAll(db, deps.secrets);
      if (rewrapped > 0) log.info({ rewrapped }, 'moved secrets to the current key');
      if (unreadable > 0) log.error({ unreadable }, 'secrets cannot be read with the configured keys');
    }),
  };
  const stopListening = listenForJobs({
    connectionString: options.databaseUrl,
    applicationName: 'yoke-worker-listen',
    onJob: () => {
      loops.jobs.wake();
      loops.deliveries.wake();
    },
    onError: (error) => {
      log.warn({ err: error }, 'lost the connection for job notifications; polling meanwhile');
    },
  });

  return {
    health: () => Object.fromEntries(Object.entries(loops).map(([name, { health }]) => [name, health()])),
    stop: async () => {
      const stopped = Object.values(loops).map(({ stop }) => stop());
      await Promise.all([
        stopListening(),
        runner.stop(JOB_GRACE_MS),
        deliveryRunner.stop(JOB_GRACE_MS),
        ...stopped,
      ]);
    },
  };
}
