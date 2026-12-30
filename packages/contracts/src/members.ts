import { z } from 'zod';
import { Id, PageQuery, Role, Timestamp, UserRef } from './common.ts';

export const Member = z.object({
  user: UserRef,
  role: Role,
  joinedAt: Timestamp,
  /** Their last activity in a session here. Null when there was none. */
  lastActiveAt: Timestamp.nullable(),
});
export type Member = z.infer<typeof Member>;
export const MemberListQuery = PageQuery;

export const UpdateMember = z.strictObject({ role: Role });
export type UpdateMember = z.infer<typeof UpdateMember>;

export const InvitationStatus = z.enum(['pending', 'accepted', 'revoked', 'expired']);
export type InvitationStatus = z.infer<typeof InvitationStatus>;

/**
 * Nobody is told about an invitation: no mail is sent. It is accepted when somebody signs in with that
 * address and the identity provider says it is verified, before it expires.
 */
export const Invitation = z.object({
  id: Id,
  email: z.email(),
  role: Role,
  status: InvitationStatus,
  invitedBy: UserRef.nullable(),
  createdAt: Timestamp,
  /** From then on it cannot be accepted. The address can be invited again. */
  expiresAt: Timestamp,
});
export type Invitation = z.infer<typeof Invitation>;

export const CreateInvitation = z.strictObject({
  email: z.email().max(254),
  role: Role.default('member'),
});
export type CreateInvitation = z.infer<typeof CreateInvitation>;
