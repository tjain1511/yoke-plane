import { z } from 'zod';

export const Id = z.uuid();
export type Id = z.infer<typeof Id>;
export const Timestamp = z.iso.datetime({ offset: true });
export const Slug = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);

/** Roles a user can hold in one organization, least to most privileged. */
export const Role = z.enum(['viewer', 'member', 'admin', 'owner']);
export type Role = z.infer<typeof Role>;

export const HarnessKind = z.enum(['fake', 'claude-code', 'codex', 'antigravity']);
export type HarnessKind = z.infer<typeof HarnessKind>;
export const ComputeKind = z.enum(['local', 'daytona', 'aws-ec2', 'railway']);
export type ComputeKind = z.infer<typeof ComputeKind>;

/** What happens when an agent wants to use a tool. */
export const ToolEffect = z.enum(['allow', 'ask', 'deny']);
export type ToolEffect = z.infer<typeof ToolEffect>;

export const ConnectorIds = z
  .array(Id)
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length, { error: 'must not name a connector twice' });

/** Stable machine-readable error codes. Add, never rename. */
export const ErrorCode = z.enum([
  'unauthenticated',
  'forbidden',
  'not_found',
  'validation_failed',
  'conflict',
  'idempotency_key_required',
  'idempotency_key_reused',
  'csrf_failed',
  'harness_not_enabled',
  'harness_account_required',
  'auth_mode_not_allowed',
  'provider_incompatible',
  'quota_exceeded',
  'session_closed',
  'turn_not_running',
  'activity_not_stoppable',
  'approval_not_pending',
  'rate_limited',
  'internal',
  'not_implemented',
  'connector_not_allowed',
  /** A broader scope locked the setting. `details` has `setting` and `scope`. */
  'setting_locked',
  /** The organization used up its machine hours of this month. */
  'budget_exceeded',
  /** A setting does not allow it. `details` has `setting` and `scope`. */
  'not_allowed_by_policy',
  /** No account of the pool can take a session now. `details` says why, and when to try again. */
  'account_pool_exhausted',
  /** The signature of a webhook is missing, wrong or too old, or there is no such webhook. */
  'signature_invalid',
  /** A sign-in to a connector cannot start. `details.reason` is a `ConnectorSignInProblem`. */
  'connector_sign_in_failed',
  /** Signing in to a harness did not work. `details.reason` is a `HarnessSignInProblem`. */
  'harness_sign_in_failed',
  /** The session has no running machine now. */
  'machine_not_running',
  /** There is no machine to wake, and the files of the last one are gone. A new one has to be asked for. */
  'machine_gone',
  /** This machine cannot do what was asked for. */
  'not_supported_by_machine',
  /** The harness has no choice of models, or this model has not that effort. */
  'model_not_available',
  'mode_not_available',
  /** A turn of the session is queued or running. Wait for it, or stop it. */
  'session_busy',
  /** The repository needs a git account, and the person has none that works. */
  'git_account_required',
  /** The git host refused, or did not answer. `details.reason` is a `GitProblem`. */
  'git_host_failed',
  /** The repository is not in a state for this. `details.problem` is a `RepositoryProblem`. */
  'repository_not_ready',
  /** More bytes or pixels than allowed. `details` has the limit. */
  'image_too_large',
  /** Not a PNG, JPEG, WebP or GIF, whatever it was called. */
  'image_type_not_supported',
  /** More images than one message may have. `details` has `limit`. */
  'too_many_images',
  /** The harness, or this model of it, cannot take images. */
  'images_not_supported',
  /** The harness cannot compact a conversation on request, or not like this. */
  'compaction_not_supported',
  /** The machine could not answer about its files. `details.problem` is a `WorkspaceProblem`. */
  'workspace_failed',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ErrorEnvelope = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;

export const PageQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
/** Someone in the same organization, as others there see them. */
export const UserRef = z.object({ id: Id, displayName: z.string(), email: z.email() });
export type UserRef = z.infer<typeof UserRef>;

/** One page of a list. Every list route answers in this shape. */
export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });
