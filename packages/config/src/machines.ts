import { z } from 'zod';

/** What the api and the worker must agree on about session machines. */
export const machineEnv = z.object({
  /** The api's address as seen from a session machine. The api only judges whether it can be reached. */
  YOKE_CONTROL_PLANE_URL: z
    .url({ protocol: /^(http|ws)s?$/, error: 'must be an http(s) or ws(s) URL' })
    .default('http://api:8080'),
  /**
   * Marks this installation's machines at a provider. Must differ from any other installation's.
   * Needed for every provider but the local one.
   */
  YOKE_PLATFORM_ID: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
    .optional(),
});
