import type { Db, WorkspaceAnswers } from '@yoke/db';
import type { Clock } from '@yoke/domain';
import type { SecretStore } from '@yoke/secrets';
import type { FastifyBaseLogger } from 'fastify';
import type { GatewayConfig } from './config.ts';
import type { Renewals } from './renewal.ts';
import type { SessionSignals } from './signals.ts';
import type { UpstreamPool } from './upstream/pool.ts';

/** Intervals of the live connections. Tests shorten them. */
export interface Timings {
  /** Fallback for a missed notification, while a call waits for its approval. */
  pollMs: number;
  /** How often a call that takes long tells the client that it is still running. */
  progressMs: number;
  /** How often an open notification stream is checked again. */
  streamCheckMs: number;
  /** How long a connection may stay at shutdown once every call is settled. Within the limit of `closeOnSignal`. */
  shutdownGraceMs: number;
}

export const DEFAULT_TIMINGS: Timings = {
  pollMs: 5_000,
  progressMs: 10_000,
  streamCheckMs: 15_000,
  shutdownGraceMs: 2_000,
};

/** What the parts of the gateway share. */
export interface Gateway {
  config: GatewayConfig;
  db: Db;
  clock: Clock;
  secrets: SecretStore;
  log: FastifyBaseLogger;
  timings: Timings;
  pool: UpstreamPool;
  signals: SessionSignals;
  renewals: Renewals;
  /** What machines answer to the tools of the platform itself. */
  answers: WorkspaceAnswers;
}
