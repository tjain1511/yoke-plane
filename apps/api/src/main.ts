import { computeAdapters } from '@yoke/compute-adapters';
import { closeOnSignal } from '@yoke/config';
import { createOutboundFetch } from '@yoke/config/outbound';
import {
  createDb,
  databaseArtifactStore,
  databaseAttachmentStore,
  databasePluginStore,
  databaseSkillStore,
  newId,
} from '@yoke/db';
import { systemClock } from '@yoke/domain';
import { createSecretStore, keyringFrom } from '@yoke/secrets';
import { loadConfig, machineAddresses } from './config.ts';
import { DEFAULT_TIMINGS } from './dependencies.ts';
import { loggerOptions } from './http/logging.ts';
import { ProviderRegions } from './provider-regions.ts';
import { buildServer } from './server.ts';

const config = loadConfig();
const db = createDb({
  connectionString: config.DATABASE_URL,
  applicationName: 'yoke-api',
  onIdleError: (error) => {
    app.log.warn({ err: error }, 'idle database connection lost');
  },
});
/** Enough to validate a profile. Only the worker makes machines. */
const provider = { platformId: config.YOKE_PLATFORM_ID };
const app = buildServer({
  config,
  db,
  clock: systemClock,
  secrets: createSecretStore({ keyring: keyringFrom(config), clock: systemClock }),
  attachments: databaseAttachmentStore,
  artifacts: databaseArtifactStore,
  skills: databaseSkillStore,
  plugins: databasePluginStore,
  computeAdapterFor: computeAdapters({
    daytona: provider,
    ec2: provider,
    railway: provider,
    machineAddresses: machineAddresses(config),
  }),
  providerRegions: new ProviderRegions(),
  // Somebody waits for the answer, with older numbers in sight.
  vendorFetch: createOutboundFetch({ allowPrivate: false, timeoutMs: 5_000, maxResponseBytes: 256 * 1024 }),
  newId,
  logger: loggerOptions(config.LOG_LEVEL),
  timings: DEFAULT_TIMINGS,
});

closeOnSignal(async () => {
  await app.close();
  await db.destroy();
}, app.log);

await app.listen({ host: config.HOST, port: config.PORT });
