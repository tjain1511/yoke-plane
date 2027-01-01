import { loadEnv, port, serviceEnv } from '@yoke/config';
import { z } from 'zod';

/** No address of the database and no key of the secret store: vendors' programs run beside this. */
const SignInEnv = serviceEnv.extend({
  PORT: port.default(8082),
  /** What the api says who it is with. The same value there. */
  YOKE_SIGN_IN_TOKEN: z.string().min(16),
  /** As in the api: whether connectors may be at private addresses and without TLS. */
  YOKE_ALLOW_PRIVATE_CONNECTORS: z.stringbool().default(false),
});

export const loadConfig = (env?: NodeJS.ProcessEnv) => loadEnv(SignInEnv, env);
