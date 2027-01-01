import { z } from 'zod';

/**
 * What the agent may do without asking. `plan`: it only reads, and proposes. `ask`: a person allows
 * every use of a tool that touches the machine or the network. `auto`: it uses the tools of its harness
 * without asking; the machine of the session is the boundary. A connector reaches outside of it, so the
 * rules of the connector decide in every mode, and `plan` also refuses what is not marked as read-only. The
 * strictest first.
 */
export const PermissionMode = z.enum(['plan', 'ask', 'auto']);
export type PermissionMode = z.infer<typeof PermissionMode>;

/** A mode as the caller can use it in a project. */
export const PermissionModeView = z.object({
  mode: PermissionMode,
  allowed: z.boolean(),
  /** Why it is not allowed. */
  reason: z.string().nullable(),
});
export type PermissionModeView = z.infer<typeof PermissionModeView>;
