import type { ComputeAdapter } from '@yoke/compute-adapters';
import type { ArtifactStore, AttachmentStore, Db, SkillStore } from '@yoke/db';
import type { Clock } from '@yoke/domain';
import type { VendorFetch } from '@yoke/harness-adapters';
import type { SecretStore } from '@yoke/secrets';
import type { FastifyServerOptions } from 'fastify';
import type { ApiConfig } from './config.ts';
import type { ProviderRegions } from './provider-regions.ts';

/** Intervals of the live connections. Tests shorten them. */
export interface Timings {
  /** Comment lines that keep an event stream open through proxies. */
  streamHeartbeatMs: number;
  /** Fallback for a missed notification, on event streams and runtime connections. */
  pollMs: number;
  /** How long a browser may leave its stream unread before it is dropped. */
  streamDrainMs: number;
  /** How long a runtime may take to say hello. */
  handshakeMs: number;
  /** How often a runtime connection is probed. One missed answer ends it. */
  runtimeProbeMs: number;
  /** How often open access is checked again, in case a notification was missed. */
  accessCheckMs: number;
  /** How long access stays open while it cannot be checked, for example because the database is away. */
  accessUnverifiedMs: number;
  /**
   * How long a browser waits for the machine to open its side. Longer than a runtime needs to notice without
   * its clocks that its connection is dead, which is four heartbeats of five seconds, and to make another.
   */
  accessConnectMs: number;
  /** The same once a machine said that it is still at work on its desktop, which may have to be installed. */
  accessPrepareMs: number;
  /** How long an SSH program may take from its connection to its login. */
  sshLoginMs: number;
  /** How often both sockets of open access are probed. */
  accessProbeMs: number;
  /** How long the shell of a terminal waits for a browser that lost its connection. */
  accessResumeMs: number;
  /** How often grants that nobody ended are looked for. */
  accessSweepMs: number;
  /** How often credentials that should have ended with their turn are looked for. */
  leaseSweepMs: number;
  /** How long requests may take to finish at shutdown. Within the limit of `closeOnSignal`. */
  shutdownGraceMs: number;
}

export const DEFAULT_TIMINGS: Timings = {
  streamHeartbeatMs: 15_000,
  pollMs: 5_000,
  streamDrainMs: 15_000,
  handshakeMs: 10_000,
  runtimeProbeMs: 30_000,
  accessCheckMs: 3_000,
  accessUnverifiedMs: 15_000,
  accessConnectMs: 30_000,
  accessPrepareMs: 420_000,
  sshLoginMs: 20_000,
  accessProbeMs: 10_000,
  accessResumeMs: 600_000,
  accessSweepMs: 30_000,
  leaseSweepMs: 10_000,
  shutdownGraceMs: 3_000,
};

/** Everything the api needs from outside. Built in main.ts, and in tests by `startTestApi`. */
export interface ApiDependencies {
  config: ApiConfig;
  db: Db;
  clock: Clock;
  secrets: SecretStore;
  /** Where the bytes of images are. */
  attachments: AttachmentStore;
  /** Where the bytes of artifacts are. */
  artifacts: ArtifactStore;
  /** Where the content of skills is. */
  skills: SkillStore;
  /** Where the packages of plugins are. */
  plugins: SkillStore;
  /** Only to check provider profiles; machines belong to the worker. Throws for an unknown kind. */
  computeAdapterFor: (kind: string) => ComputeAdapter;
  providerRegions: ProviderRegions;
  /** Reaches the vendors of harnesses, to ask for the limits of a plan. Public addresses only. */
  vendorFetch: VendorFetch;
  /** Makes request IDs. */
  newId: () => string;
  logger: NonNullable<FastifyServerOptions['logger']>;
  timings: Timings;
}
