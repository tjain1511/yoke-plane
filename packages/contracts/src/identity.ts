import { z } from 'zod';
import { Id, Role, Slug, Timestamp } from './common.ts';

export const Organization = z.object({ id: Id, slug: Slug, name: z.string(), role: Role });
export type Organization = z.infer<typeof Organization>;

export const Me = z.object({
  user: z.object({ id: Id, email: z.email(), displayName: z.string() }),
  organizations: z.array(Organization),
  activeOrganizationSlug: Slug.nullable(),
  csrfToken: z.string(),
  /** May change the settings of the whole deployment. */
  platformAdmin: z.boolean().optional(),
});
export type Me = z.infer<typeof Me>;

/** Why a sign-in ended on `/sign-in/error?reason=<reason>`. */
export const SignInErrorReason = z.enum([
  /** The sign-in took too long, or was started in another browser. */
  'expired',
  /** The answer does not belong to the sign-in this browser started. */
  'invalid_state',
  /** The identity provider refused, or the person cancelled. */
  'provider_refused',
  'provider_unavailable',
  'account_disabled',
  /** The email address belongs to an account with another sign-in. */
  'email_taken',
  /** Signed in, but a member of no organization. */
  'no_organization',
  /** Something broke on our side. */
  'unexpected',
]);
export type SignInErrorReason = z.infer<typeof SignInErrorReason>;

export const SetActiveOrganization = z.object({ organizationSlug: Slug });

export const Project = z.object({ id: Id, slug: Slug, name: z.string(), createdAt: Timestamp });
export type Project = z.infer<typeof Project>;
export const CreateProject = z.object({ slug: Slug, name: z.string().min(1).max(120) });
export type CreateProject = z.infer<typeof CreateProject>;
