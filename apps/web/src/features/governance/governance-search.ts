import { Id, UsageGroupBy } from '@yoke/contracts';
import { z } from 'zod';

export const RulesSearch = z.object({
  /** Whose settings. Left out: the organization's. */
  scope: z.enum(['project', 'user', 'platform']).optional().catch(undefined),
  project: Id.optional().catch(undefined),
  view: z.literal('history').optional().catch(undefined),
});
export type RulesSearch = z.infer<typeof RulesSearch>;

export const UsageSearch = z.object({
  /** Left out: machines. */
  view: z.literal('cost').optional().catch(undefined),
  by: UsageGroupBy.optional().catch(undefined),
  /** Administrators see everybody's usage unless they ask for their own. */
  owner: z.literal('me').optional().catch(undefined),
});

export const MembersSearch = z.object({
  /** Opens the dialog for a new invitation. */
  invite: z.literal(true).optional().catch(undefined),
});
