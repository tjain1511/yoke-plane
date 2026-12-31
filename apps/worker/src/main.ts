import { once } from 'node:events';
import { computeAdapters, listLocalMachines } from '@yoke/compute-adapters';
import { closeOnSignal } from '@yoke/config';
import { createDb } from '@yoke/db';
import { systemClock } from '@yoke/domain';
import { createSecretStore, keyringFrom } from '@yoke/secrets';
import { loadConfig } from './config.ts';
import { environmentCredentials, storedCredentials, withFallback } from './controller/credentials.ts';
import { createEventSender } from './events/send.ts';
import { createHealthServer, type LocalMachine } from './health-server.ts';
import { createLogger } from './logging.ts';
import { readMetrics } from './metrics.ts';
import { startWorker } from './worker.ts';

const config = loadConfig();
const log = createLogger(config.LOG_LEVEL);
const development = config.YOKE_ENV === 'development';
const db = createDb({
  connectionString: config.DATABASE_URL,
  applicationName: 'yoke-worker',
  // A running singleton loop holds one connection for its lock and needs another to work.
  maxConnections: config.YOKE_JOB_CONCURRENCY + config.YOKE_EVENT_DELIVERY_CONCURRENCY + 10,
  onIdleError: (error) => {
    log.warn({ err: error }, 'idle database connection lost');
  },
});

const keyring = keyringFrom(config);
const secrets = createSecretStore({ keyring, clock: systemClock });
const stored = storedCredentials({
  db,
  secrets,
  clock: systemClock,
  cacheSeconds: config.YOKE_CREDENTIAL_CACHE_SECONDS,
});
const machines = { platformId: config.YOKE_PLATFORM_ID, runtimeBundle: config.YOKE_RUNTIME_BUNDLE };
const fromEnvironment = environmentCredentials({
  env: process.env,
  allowed: config.YOKE_PROVIDER_CREDENTIAL_ENV,
});
// A control plane behind a private certificate authority has to be trusted by its runtimes too.
const { NODE_EXTRA_CA_CERTS } = process.env;
const runtimeEnv = {
  LOG_LEVEL: config.LOG_LEVEL,
  ...(NODE_EXTRA_CA_CERTS !== undefined && { NODE_EXTRA_CA_CERTS }),
};

const worker = startWorker({
  deps: {
    db,
    clock: systemClock,
    log,
    adapterFor: computeAdapters({
      local: { baseDir: config.YOKE_MACHINES_DIR, runtimeEnv },
      daytona: machines,
      // The keys that open EC2 machines are derived from those of the secret store.
      ec2: { ...machines, accessKeys: keyring },
      railway: machines,
      // The api knows the others and checks them with the profile. Without this one no runtime connects.
      machineAddresses: { YOKE_CONTROL_PLANE_URL: config.YOKE_CONTROL_PLANE_URL },
    }),
    startedAt: systemClock.now(),
    credentials: development ? withFallback(stored, fromEnvironment) : stored,
    secrets,
    keyring,
    sendEvent: createEventSender({
      allowPrivate: config.YOKE_ALLOW_PRIVATE_CONNECTORS,
      timeoutMs: config.YOKE_EVENT_DELIVERY_TIMEOUT_SECONDS * 1000,
    }),
    settings: {
      controlPlaneUrl: config.YOKE_CONTROL_PLANE_URL,
      runtimeVersion: config.YOKE_RUNTIME_VERSION,
      bootTimeoutSeconds: config.YOKE_BOOT_TIMEOUT_SECONDS,
      runtimeSilenceSeconds: config.YOKE_RUNTIME_SILENCE_SECONDS,
      reconcileGraceSeconds: config.YOKE_RECONCILE_GRACE_SECONDS,
      cleanupAlertSeconds: config.YOKE_CLEANUP_ALERT_SECONDS,
      allowProcessIsolation: development,
    },
  },
  databaseUrl: config.DATABASE_URL,
  jobs: {
    concurrency: config.YOKE_JOB_CONCURRENCY,
    deliveryConcurrency: config.YOKE_EVENT_DELIVERY_CONCURRENCY,
    leaseSeconds: config.YOKE_JOB_LEASE_SECONDS,
    pollSeconds: config.YOKE_JOB_POLL_SECONDS,
  },
  clockIntervalSeconds: config.YOKE_CLOCK_INTERVAL_SECONDS,
  reconcileIntervalSeconds: config.YOKE_RECONCILE_INTERVAL_SECONDS,
});
const localMachines = async (): Promise<LocalMachine[]> => {
  const machines: LocalMachine[] = [];
  for await (const { ref, state } of listLocalMachines(config.YOKE_MACHINES_DIR)) {
    machines.push({ machineKey: ref.machineKey, state });
  }
  return machines;
};
const server = createHealthServer(worker.health, {
  localMachines: config.NODE_ENV === 'production' ? undefined : localMachines,
  metrics: {
    token: config.YOKE_METRICS_TOKEN,
    read: () => readMetrics({ db, clock: systemClock, log, health: worker.health }),
  },
});

closeOnSignal(async () => {
  await worker.stop();
  server.close();
  server.closeAllConnections();
  await db.destroy();
}, log);

server.listen(config.PORT, config.HOST);
await once(server, 'listening');
log.info({ port: config.PORT }, 'worker started');
