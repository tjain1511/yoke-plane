import { z } from 'zod';
import { Timestamp, UserRef } from './common.ts';

export const AwsSignInStatus = z.enum(['pending', 'signed_in', 'ended']);
export type AwsSignInStatus = z.infer<typeof AwsSignInStatus>;

/**
 * Of a connection with AWS IAM Identity Center: who signed in, or what somebody has to do now to sign in.
 * Tokens stay in the secret store.
 */
export const AwsSignInView = z.object({
  status: AwsSignInStatus,
  /** Whose rights in AWS sessions get. Null when they left the organization. */
  user: UserRef.nullable(),
  /** The page of AWS to open and the code that it has to show. Only while pending, and only for `user`. */
  verificationUri: z.url({ protocol: /^https?$/ }).nullable(),
  userCode: z.string().nullable(),
  /** When the code ends. Only while pending. */
  codeExpiresAt: Timestamp.nullable(),
  /** How long to wait before asking whether it is done. */
  pollSeconds: z.number().int().positive(),
  signedInAt: Timestamp.nullable(),
  /**
   * When somebody has to sign in again, as far as AWS says. Null when it does not: it may then renew the
   * sign-in by itself until it ends the session, which nobody is told in advance.
   */
  endsAt: Timestamp.nullable(),
  /** Why it ended, without a full stop. */
  problem: z.string().nullable(),
});
export type AwsSignInView = z.infer<typeof AwsSignInView>;

export const AwsAccountId = z.string().regex(/^\d{12}$/, { error: 'must be 12 digits' });
/** What whoever signed in can use there. */
export const AwsAccountList = z.object({
  items: z.array(z.object({ id: AwsAccountId, name: z.string() })),
  nextCursor: z.null(),
});
export type AwsAccountList = z.infer<typeof AwsAccountList>;
/** The permission sets of one account, by their names. */
export const AwsRoleList = z.object({
  items: z.array(z.object({ name: z.string() })),
  nextCursor: z.null(),
});
export type AwsRoleList = z.infer<typeof AwsRoleList>;
