import { z } from 'zod';

/** What connectors may reach. The api refuses to create others, the gateway refuses to use them. */
export const connectorEnv = z.object({
  /**
   * Whether connectors may be commands. The gateway runs them on its own host with its own rights, so
   * whoever may add a connector for the organization can run anything there. By default in
   * development only.
   */
  YOKE_ALLOW_STDIO_CONNECTORS: z.stringbool().optional(),
  /**
   * Whether connectors may have http:// and private addresses. Any member can add a connector, so this
   * opens the gateway's network to them. By default in development only.
   */
  YOKE_ALLOW_PRIVATE_CONNECTORS: z.stringbool().optional(),
});

/** Fills in the defaults that depend on YOKE_ENV. */
export const connectorDefaults = (
  env: z.output<typeof connectorEnv> & { YOKE_ENV: 'development' | 'production' },
) => ({
  YOKE_ALLOW_STDIO_CONNECTORS: env.YOKE_ALLOW_STDIO_CONNECTORS ?? env.YOKE_ENV === 'development',
  YOKE_ALLOW_PRIVATE_CONNECTORS: env.YOKE_ALLOW_PRIVATE_CONNECTORS ?? env.YOKE_ENV === 'development',
});
