import { SessionStatus } from '@yoke/contracts';
import { z } from 'zod';

/** The filters live in the address, so a view can be shared and survives going back. */
export const SessionSearch = z.object({
  owner: z.enum(['me', 'all']).optional().catch(undefined),
  status: SessionStatus.optional().catch(undefined),
});
export type SessionSearch = z.infer<typeof SessionSearch>;
