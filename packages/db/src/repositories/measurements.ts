import { sql } from 'kysely';
import type { Db } from '../client.ts';

export interface QueueDepth {
  kind: string;
  /** Due, and nobody has started them. */
  waiting: number;
  running: number;
  /** Not due yet. */
  later: number;
  /** How long the first of those that wait has been due. */
  oldestSeconds: number;
}
export interface Measurements {
  sessions: { status: string; count: number }[];
  /** Without machines that are gone. */
  machines: { status: string; provider: string; count: number }[];
  jobs: QueueDepth[];
}

/** Cross-tenant: how much there is of what, for metrics. Names no organization. */
export async function measurePlatform(db: Db, now: Date): Promise<Measurements> {
  const [sessions, machines, jobs] = await Promise.all([
    sql<Measurements['sessions'][number]>`
      select status, sessions as count from count_sessions()`.execute(db),
    sql<Measurements['machines'][number]>`
      select status, provider, machines as count from count_live_machines()`.execute(db),
    sql<QueueDepth>`
      select kind, waiting, running, later, oldest_seconds as "oldestSeconds" from measure_jobs(${now})`.execute(
      db,
    ),
  ]);
  return { sessions: sessions.rows, machines: machines.rows, jobs: jobs.rows };
}
