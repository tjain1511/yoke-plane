import { loadEnv, port, serviceEnv } from '@yoke/config';
import { z } from 'zod';

/** No address of the database and no key of the secret store: vendors' programs run beside this. */
const SignInEnv = serviceEnv.extend({
  PORT: port.default(8082),
  /** What the api says who it is with. The same value there. */
  YOKE_SIGN_IN_TOKEN: z.string().min(16),
});

export const loadConfig = (env?: NodeJS.ProcessEnv) => loadEnv(SignInEnv, env);
