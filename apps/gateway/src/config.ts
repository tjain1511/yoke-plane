import { connectorDefaults, connectorEnv, databaseEnv, loadEnv, port, serviceEnv } from '@yoke/config';
import { metricsEnv } from '@yoke/config/metrics';
import { checkSecretsEnv, secretsEnv } from '@yoke/secrets';
import { z } from 'zod';

const seconds = z.coerce.number().int().positive();

const GatewayEnv = serviceEnv
  .extend({
    ...databaseEnv.shape,
    ...secretsEnv.shape,
    ...metricsEnv.shape,
    ...connectorEnv.shape,
    PORT: port.default(8090),
    YOKE_ENV: z.enum(['development', 'production']).default('production'),
    /** How long a connector may take to connect and to list its tools. */
    YOKE_CONNECTOR_CONNECT_TIMEOUT_SECONDS: seconds.default(15),
    /** How long one call may take, not counting the wait for an approval. */
    YOKE_CONNECTOR_CALL_TIMEOUT_SECONDS: seconds.default(120),
    /** When an unused connection is closed and an unused command is stopped. */
    YOKE_CONNECTOR_IDLE_SECONDS: seconds.default(300),
    /** The longest answer a connector may give. */
    YOKE_CONNECTOR_MAX_RESPONSE_BYTES: z.coerce.number().int().positive().default(5_242_880),
  })
  .superRefine(checkSecretsEnv)
  .transform((env) => ({ ...env, ...connectorDefaults(env) }));
export type GatewayConfig = z.output<typeof GatewayEnv>;

export const loadConfig = (env?: NodeJS.ProcessEnv): GatewayConfig => loadEnv(GatewayEnv, env);
