import { z } from 'zod';
import { MACHINE_SETTINGS } from '../machine-settings.ts';

/** The settings of a provider profile with kind `daytona`. */
export const DaytonaConfig = z.strictObject({
  baseUrl: z.url({ protocol: /^https?$/ }).default('https://api.daytona.com'),
  /** Read by the development credential resolver, not here. */
  apiKeyEnv: z.string().optional(),
  /** A region ID. Without it Daytona chooses, and may choose another country each time. */
  region: z.string().min(1).optional(),
  /** Must have a shell, `setpriv`, `setsid`, `flock`, `tar`, `sha256sum` and curl or wget. */
  image: z.string().min(1).optional(),
  cpu: z.number().positive().default(1),
  memoryMib: z.number().int().positive().default(2048),
  diskMib: z.number().int().positive().optional(),
  /**
   * Applied when the machine is created. With `blockAll` or `allowDomains`, allow the control plane,
   * the model provider and, unless the image has everything, `nodejs.org` and `registry.npmjs.org`.
   */
  networkPolicy: z
    .strictObject({
      blockAll: z.boolean().optional(),
      allowDomains: z.array(z.string().min(1)).optional(),
      allowCidrs: z.array(z.string().min(1)).optional(),
    })
    .optional(),
  ...MACHINE_SETTINGS,
});
export type DaytonaConfig = z.output<typeof DaytonaConfig>;
