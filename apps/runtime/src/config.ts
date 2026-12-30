import { loadEnv } from '@yoke/config';
import { z } from 'zod';

const RuntimeEnv = z.object({
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  YOKE_CONTROL_PLANE_URL: z.url({ protocol: /^(http|ws)s?$/, error: 'must be an http(s) or ws(s) URL' }),
  YOKE_RUNTIME_TOKEN: z.string().min(20),
  YOKE_WORKDIR: z.string().min(1),
  YOKE_RUNTIME_VERSION: z.string().default('dev'),
  /** Machines of the local provider share one system, so each looks only at its own processes. */
  YOKE_SHARED_HOST: z.stringbool().default(false),
  YOKE_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(10).default(5_000),
});
export type RuntimeConfig = z.infer<typeof RuntimeEnv>;

export const loadConfig = (env?: NodeJS.ProcessEnv): RuntimeConfig => loadEnv(RuntimeEnv, env);
