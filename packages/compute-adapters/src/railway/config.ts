import type { MachineOutline } from '@yoke/contracts';
import { z } from 'zod';
import { MACHINE_SETTINGS } from '../machine-settings.ts';

/** The settings of a provider profile with kind `railway`. */
export const RailwayConfig = z.strictObject({
  projectId: z.uuid(),
  environment: z.string().trim().min(1).default('production'),
  /** Wins over `environment`. */
  environmentId: z.uuid().optional(),
  region: z.string().min(1).optional(),
  /** Must have bash, `setpriv`, `setsid`, `flock`, `useradd`, `tar`, `gzip` and curl or wget. */
  image: z.string().min(1).optional(),
  cpu: z.number().positive().optional(),
  memoryMib: z.number().int().positive().optional(),
  ...MACHINE_SETTINGS,
});
export type RailwayConfig = z.output<typeof RailwayConfig>;

/** What is not set comes from the plan. The disk cannot be chosen. */
export const railwayOutline = ({ region, cpu, memoryMib }: RailwayConfig): MachineOutline => ({
  region,
  vcpus: { min: cpu, max: cpu },
  memoryMib: { min: memoryMib, max: memoryMib },
});
