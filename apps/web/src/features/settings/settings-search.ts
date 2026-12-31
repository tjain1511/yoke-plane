import { HarnessKind, Id } from '@yoke/contracts';
import { z } from 'zod';

export const HarnessAccountsSearch = z.object({
  /** Opens the dialog for a new account, with this harness chosen when it names one. */
  new: z
    .union([z.literal(true), HarnessKind])
    .optional()
    .catch(undefined),
});

export const NewProviderSearch = z.object({
  /** The profile that the first steps created, so that a reload goes on from there. */
  profile: Id.optional().catch(undefined),
});

export const NewConnectorSearch = z.object({
  /** The connector that the first steps created, so that a reload goes on from there. */
  connector: Id.optional().catch(undefined),
  /** The plugin whose server the connector is for, and the plugin's name for it. */
  plugin: Id.optional().catch(undefined),
  server: z.string().optional().catch(undefined),
});
