import { closeOnSignal } from '@yoke/config';
import { createDb, newId } from '@yoke/db';
import { systemClock } from '@yoke/domain';
import { createSecretStore, keyringFrom } from '@yoke/secrets';
import { loadConfig } from './config.ts';
import { DEFAULT_TIMINGS } from './dependencies.ts';
import { loggerOptions } from './logging.ts';
import { buildServer } from './server.ts';

const config = loadConfig();
const db = createDb({
  connectionString: config.DATABASE_URL,
  applicationName: 'yoke-gateway',
  onIdleError: (error) => {
    app.log.warn({ err: error }, 'idle database connection lost');
  },
});
const app = buildServer({
  config,
  db,
  clock: systemClock,
  secrets: createSecretStore({ keyring: keyringFrom(config), clock: systemClock }),
  newId,
  logger: loggerOptions(config.LOG_LEVEL),
  timings: DEFAULT_TIMINGS,
});

closeOnSignal(async () => {
  await app.close();
  await db.destroy();
}, app.log);

await app.listen({ host: config.HOST, port: config.PORT });
