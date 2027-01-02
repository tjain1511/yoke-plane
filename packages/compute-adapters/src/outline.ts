import type { ComputeKind, MachineOutline, SizeRange } from '@yoke/contracts';
import { z } from 'zod';
import { DaytonaConfig, daytonaOutline } from './daytona/config.ts';
import { Ec2Config, ec2Outline } from './ec2/config.ts';
import { RailwayConfig, railwayOutline } from './railway/config.ts';

const known = (range: SizeRange | undefined) =>
  range && (range.min !== undefined || range.max !== undefined) ? range : undefined;

function outlineOf(kind: ComputeKind, config: unknown): MachineOutline {
  switch (kind) {
    case 'local':
      return {};
    case 'daytona':
      return daytonaOutline(DaytonaConfig.parse(config));
    case 'aws-ec2':
      return ec2Outline(Ec2Config.parse(config));
    case 'railway':
      return railwayOutline(RailwayConfig.parse(config));
  }
}

/** What a stored configuration says about its machines, without asking the provider. */
export function machineOutline(kind: ComputeKind, config: unknown): MachineOutline {
  let outline: MachineOutline;
  try {
    outline = outlineOf(kind, config);
  } catch (error) {
    // A configuration that the adapter refuses makes no machines, and its check says why.
    if (error instanceof z.ZodError) return {};
    throw error;
  }
  const { vcpus, memoryMib, diskMib } = outline;
  return { ...outline, vcpus: known(vcpus), memoryMib: known(memoryMib), diskMib: known(diskMib) };
}
