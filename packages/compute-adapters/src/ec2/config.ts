import type { MachineOutline } from '@yoke/contracts';
import { z } from 'zod';
import { MACHINE_SETTINGS } from '../machine-settings.ts';

/** The settings of a provider profile with kind `aws-ec2`. */
export const Ec2Config = z.strictObject({
  region: z.string().regex(/^[a-z]{2,4}(-[a-z]+)+-\d{1,2}$/, 'must be an AWS region'),
  instanceType: z
    .string()
    .regex(/^[a-z][a-z0-9-]*\.[a-z0-9-]+$/, 'must be an instance type')
    .default('t3.small'),
  /**
   * Must run cloud-init and systemd, let its default user use `sudo` without a password, and have what
   * the bootstrap needs, as Ubuntu does.
   */
  imageId: z
    .string()
    .regex(/^ami-[0-9a-f]{8,17}$/, 'must be an AMI ID')
    .optional(),
  subnetId: z
    .string()
    .regex(/^subnet-[0-9a-f]{8,17}$/, 'must be a subnet ID')
    .optional(),
  volumeGib: z.number().int().min(8).max(1000).default(16),
  ...MACHINE_SETTINGS,
});
export type Ec2Config = z.output<typeof Ec2Config>;

export const Ec2Credentials = z.object({
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
  sessionToken: z.string().min(1).optional(),
});
export type Ec2Credentials = z.output<typeof Ec2Credentials>;

/** The type decides processors and memory. Only AWS knows how many. */
export const ec2Outline = ({ region, instanceType, volumeGib }: Ec2Config): MachineOutline => ({
  region,
  instanceType,
  diskMib: { min: volumeGib * 1024, max: volumeGib * 1024 },
});
