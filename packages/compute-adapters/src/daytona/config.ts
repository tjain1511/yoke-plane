import { checkDaytonaLimits, type MachineOutline } from '@yoke/contracts';
import { z } from 'zod';
import { MACHINE_SETTINGS } from '../machine-settings.ts';

/** The settings of a provider profile with kind `daytona`. */
export const DaytonaConfig = z
  .strictObject({
    baseUrl: z.url({ protocol: /^https?$/ }).default('https://api.daytona.com'),
    /** Read by the development credential resolver, not here. */
    apiKeyEnv: z.string().optional(),
    /** A region ID. Without it Daytona chooses, and may choose another country each time. */
    region: z.string().min(1).optional(),
    /** Must have a shell, `setpriv`, `setsid`, `flock`, `tar`, `sha256sum` and curl or wget. */
    image: z.string().min(1).optional(),
    /** Guaranteed, in cores of two vCPU. */
    cpu: z.number().positive().default(1),
    /** What the machine may use when there is room. Without it Daytona takes its own default. */
    cpuMax: z.number().positive().multipleOf(0.5).optional(),
    memoryMib: z.number().int().positive().default(2048),
    memoryMaxMib: z.number().int().positive().optional(),
    diskMib: z.number().int().positive().optional(),
    diskMaxMib: z.number().int().positive().optional(),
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
  })
  .check(checkDaytonaLimits);
export type DaytonaConfig = z.output<typeof DaytonaConfig>;

/** Daytona counts in cores, of which a machine sees two processors each. */
export const VCPUS_PER_CORE = 2;

/** The defaults that Daytona chooses itself are left out. */
export function daytonaOutline(config: DaytonaConfig): MachineOutline {
  const { region, cpu, cpuMax, memoryMib, memoryMaxMib, diskMib, diskMaxMib } = config;
  return {
    region,
    vcpus: { min: cpu * VCPUS_PER_CORE, max: cpuMax && cpuMax * VCPUS_PER_CORE },
    memoryMib: { min: memoryMib, max: memoryMaxMib },
    diskMib: { min: diskMib, max: diskMaxMib },
  };
}
