import { z } from 'zod';
import { Id } from './common.ts';

/**
 * What a session is given besides its machine and its harness account. When one of them does not work, the
 * agent starts without it, and the conversation and the agent are told (ADR 0042).
 */
export const ResourceKind = z.enum(['connection', 'connector', 'skill', 'plugin', 'git_account']);
export type ResourceKind = z.infer<typeof ResourceKind>;

/** What would help. `unavailable`: nothing that people of this installation can do for sure, or not known. */
export const UnavailableCode = z.enum(['sign_in_required', 'disabled', 'not_allowed', 'unavailable']);
export type UnavailableCode = z.infer<typeof UnavailableCode>;

export const ResourceRef = z.object({ kind: ResourceKind, id: Id, name: z.string().max(200) });
export type ResourceRef = z.infer<typeof ResourceRef>;

/** Something that a turn starts without. `reason` goes after a colon, without a full stop and without a value. */
export const UnavailableResource = ResourceRef.extend({
  code: UnavailableCode,
  reason: z.string().max(1_000),
});
export type UnavailableResource = z.infer<typeof UnavailableResource>;

/**
 * From the runtime: which skills and plugins of a turn could not be put on the machine. Sent when there are
 * any, and with none when the turn asked for it with `reportPackages`.
 */
export const PackagesReported = z.object({
  type: z.literal('packages.reported'),
  missing: z
    .array(
      z.object({
        kind: ResourceKind.extract(['skill', 'plugin']),
        name: z.string().max(200),
        reason: z.string().max(1_000),
      }),
    )
    .max(200),
});
export type PackagesReported = z.infer<typeof PackagesReported>;
