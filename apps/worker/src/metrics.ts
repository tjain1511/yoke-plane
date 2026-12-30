import { Counter, createRegistry, Gauge, Histogram, LONG_BUCKETS } from '@yoke/config/metrics';
import { type Db, measurePlatform } from '@yoke/db';
import type { Clock } from '@yoke/domain';
import type { Logger } from 'pino';
import type { LoopHealth } from './loop.ts';

// One set for the process. No label names an organization, a session or a machine: their number has no
// limit, and whoever reads metrics may not know them.
const registry = createRegistry('worker');
const registers = [registry];

export const jobDuration = new Histogram({
  name: 'yoke_job_duration_seconds',
  help: 'Runs of jobs. `failed` will be tried again, `given_up` will not, `lease_lost` runs elsewhere.',
  labelNames: ['kind', 'outcome'] as const,
  buckets: LONG_BUCKETS,
  registers,
});
export const turnsGivenUp = new Counter({
  name: 'yoke_turns_given_up_total',
  help: 'Turns that the platform ended because they could not run.',
  registers,
});
export const machinesEnded = new Counter({
  name: 'yoke_machines_ended_total',
  help: 'Machines whose teardown began, by reason. `runtime_lost`: nothing was heard from it.',
  labelNames: ['reason'] as const,
  registers,
});
export const approvalWait = new Histogram({
  name: 'yoke_approval_wait_seconds',
  help: 'How long approvals waited until nobody could answer any more.',
  labelNames: ['outcome'] as const,
  buckets: LONG_BUCKETS,
  registers,
});
export const deliveries = new Counter({
  name: 'yoke_event_delivery_attempts_total',
  help: 'Attempts to send an event: `delivered`, `failed` with another to come, or `given_up`.',
  labelNames: ['outcome'] as const,
  registers,
});
export const repairs = new Counter({
  name: 'yoke_reconciler_actions_total',
  help: 'Differences between the database and the providers that were repaired.',
  labelNames: ['action'] as const,
  registers,
});
export const reconcileErrors = new Counter({
  name: 'yoke_reconciler_errors_total',
  help: 'Machines and provider profiles that could not be checked.',
  registers,
});
export const cleanupAlerts = new Counter({
  name: 'yoke_cleanup_alerts_total',
  help: 'Machines that could not be destroyed within YOKE_CLEANUP_ALERT_SECONDS.',
  registers,
});

const loops = new Gauge({
  name: 'yoke_loop_ok',
  help: '1 while a loop of the worker succeeded lately.',
  labelNames: ['loop'] as const,
  registers,
});
// The rest is read from the database, so every worker says the same. Use max(), not sum().
const measured = new Gauge({
  name: 'yoke_measurements_ok',
  help: '1 when the counts below could be read from the database just now.',
  registers,
});
const sessions = new Gauge({
  name: 'yoke_sessions',
  help: 'Sessions of all organizations.',
  labelNames: ['status'] as const,
  registers,
});
const machines = new Gauge({
  name: 'yoke_machines',
  help: 'Machines that are not gone.',
  labelNames: ['status', 'provider'] as const,
  registers,
});
const jobs = new Gauge({
  name: 'yoke_jobs',
  help: 'Unfinished jobs: `waiting` are due, `later` are not yet.',
  labelNames: ['kind', 'state'] as const,
  registers,
});
const oldestJob = new Gauge({
  name: 'yoke_job_oldest_waiting_seconds',
  help: 'How long the first job that waits has been due.',
  labelNames: ['kind'] as const,
  registers,
});

export interface MetricsSource {
  db: Db;
  clock: Clock;
  log: Logger;
  health: () => Record<string, LoopHealth>;
}

export const metricsType = registry.contentType;

/** Never fails for want of the database: that is when somebody looks at metrics. */
export async function readMetrics({ db, clock, log, health }: MetricsSource): Promise<string> {
  for (const [loop, { ok }] of Object.entries(health())) loops.set({ loop }, ok ? 1 : 0);
  const now = await measurePlatform(db, clock.now()).catch((error: unknown) => {
    log.warn({ err: error }, 'could not count sessions, machines and jobs');
  });
  // What there is none of any more has no row, and must not keep its last value.
  for (const gauge of [sessions, machines, jobs, oldestJob]) gauge.reset();
  measured.set(now ? 1 : 0);
  for (const { status, count } of now?.sessions ?? []) sessions.set({ status }, count);
  for (const { status, provider, count } of now?.machines ?? []) machines.set({ status, provider }, count);
  for (const { kind, waiting, running, later, oldestSeconds } of now?.jobs ?? []) {
    for (const [state, count] of Object.entries({ waiting, running, later }))
      jobs.set({ kind, state }, count);
    oldestJob.set({ kind }, oldestSeconds);
  }
  return registry.metrics();
}
