import { closeOnSignal } from '@yoke/config';
import { getHarnessAdapter, registeredHarnessKinds } from '@yoke/harness-adapters';
import { detectAccess } from './access.ts';
import { loadConfig } from './config.ts';
import { createLogger } from './logger.ts';
import { Redactor } from './redactor.ts';
import { Runtime } from './runtime.ts';

const config = loadConfig();
// Child processes get a clean environment anyway; this protects against one that does not.
delete process.env['YOKE_RUNTIME_TOKEN'];

const redactor = new Redactor();
redactor.remember('runtime-token', [config.YOKE_RUNTIME_TOKEN]);
const log = createLogger(config.LOG_LEVEL, redactor);
const runtime = new Runtime({
  controlPlaneUrl: config.YOKE_CONTROL_PLANE_URL,
  token: config.YOKE_RUNTIME_TOKEN,
  runtimeVersion: config.YOKE_RUNTIME_VERSION,
  workdir: config.YOKE_WORKDIR,
  harnesses: registeredHarnessKinds(),
  access: await detectAccess(config.YOKE_WORKDIR, log),
  getAdapter: getHarnessAdapter,
  sharedHost: config.YOKE_SHARED_HOST,
  heartbeatIntervalMs: config.YOKE_HEARTBEAT_INTERVAL_MS,
  redactor,
  log,
});

closeOnSignal(() => runtime.stop('signal'), log);
runtime.start();
await runtime.done;
log.info('stopped');
process.exit(0);
