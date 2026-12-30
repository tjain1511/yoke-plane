import type { ComputeKind } from '@yoke/contracts';
import { Box, Cloud, Laptop, type LucideIcon, TrainFront } from 'lucide-react';

/** Tells the kinds of machines apart where there is no room for their name. */
export const PROVIDER_ICONS: Record<ComputeKind, LucideIcon> = {
  local: Laptop,
  daytona: Box,
  'aws-ec2': Cloud,
  railway: TrainFront,
};
