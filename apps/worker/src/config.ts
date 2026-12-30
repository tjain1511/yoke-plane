import {
  connectorDefaults,
  connectorEnv,
  databaseEnv,
  loadEnv,
  machineEnv,
  port,
  serviceEnv,
} from '@yoke/config';
import { metricsEnv } from '@yoke/config/metrics';
import { checkSecretsEnv, secretsEnv } from '@yoke/secrets';
import { z } from 'zod';

const seconds = (min: number, fallback: number) => z.coerce.number().int().min(min).default(fallback);

const WorkerEnv = serviceEnv
  .extend({
    ...databaseEnv.shape,
    ...secretsEnv.shape,
    ...metricsEnv.shape,
    // One switch for every address that users choose: here, where events are sent.
    ...connectorEnv.shape,
    ...machineEnv.shape,
    /** Anything but `development` refuses development-only features, such as the local provider. */
    YOKE_ENV: z.enum(['development', 'production']).default('production'),
    PORT: port.default(8081),
    NODE_ENV: z.string().default('development'),
    YOKE_RUNTIME_VERSION: z.string().default('dev'),
    /** The self-contained runtime that is installed on real machines. */
    YOKE_RUNTIME_BUNDLE: z.string().default('/opt/yoke/runtime/main.mjs'),
    /** Development only: variables of the worker that profiles without stored credentials may use. */
    YOKE_PROVIDER_CREDENTIAL_ENV: z
      .string()
      .default('DAYTONA_API_KEY')
      .transform((names) => names.split(',').map((name) => name.trim())),
    /** Where the local compute adapter keeps its machines. */
    YOKE_MACHINES_DIR: z.string().default('/tmp/yoke-machines'),

    YOKE_JOB_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
    YOKE_JOB_LEASE_SECONDS: seconds(5, 60),
    /** New jobs announce themselves. Polling finds the delayed ones. */
    YOKE_JOB_POLL_SECONDS: seconds(1, 2),

    /** Events that are sent to subscribers at the same time, and how long one may take to answer. */
    YOKE_EVENT_DELIVERY_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
    YOKE_EVENT_DELIVERY_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(30).default(10),

    YOKE_CLOCK_INTERVAL_SECONDS: seconds(1, 15),
    YOKE_RECONCILE_INTERVAL_SECONDS: seconds(1, 60),
    /** How long the reconciler keeps a provider credential in memory. 0 reads it on every pass. */
    YOKE_CREDENTIAL_CACHE_SECONDS: seconds(0, 300),
    YOKE_BOOT_TIMEOUT_SECONDS: seconds(5, 120),
    /** A running machine whose runtime is silent for this long is given up. Heartbeats come every 5 seconds. */
    YOKE_RUNTIME_SILENCE_SECONDS: seconds(15, 60),
    /** How long provisioning may stand still, or an unknown machine exist, before the reconciler acts. */
    YOKE_RECONCILE_GRACE_SECONDS: seconds(1, 120),
    /** A machine that takes longer than this to destroy is reported. */
    YOKE_CLEANUP_ALERT_SECONDS: seconds(1, 900),
  })
  .superRefine(checkSecretsEnv)
  .transform((env) => ({ ...env, ...connectorDefaults(env) }));
export type WorkerConfig = z.infer<typeof WorkerEnv>;

export const loadConfig = (env?: NodeJS.ProcessEnv): WorkerConfig => loadEnv(WorkerEnv, env);
