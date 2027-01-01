import { closeOnSignal } from '@yoke/config';
import { loadConfig } from './config.ts';
import { buildServer } from './server.ts';

const config = loadConfig();
const app = buildServer({
  token: config.YOKE_SIGN_IN_TOKEN,
  options: { allowPrivate: config.YOKE_ALLOW_PRIVATE_CONNECTORS },
  logger: { level: config.LOG_LEVEL, base: { service: 'sign-in' } },
});
closeOnSignal(() => app.close(), app.log);
await app.listen({ host: config.HOST, port: config.PORT });
