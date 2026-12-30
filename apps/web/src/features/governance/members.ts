import { type InvitationStatus, type Member, Role } from '@yoke/contracts';
import type { BadgeProps } from '@yoke/ui';

export const ROLES: Record<Role, { name: string; description: string }> = {
  viewer: { name: 'Viewer', description: 'Reads settings and sees projects, but runs nothing.' },
  member: { name: 'Member', description: 'Runs sessions, with accounts and connectors of their own.' },
  admin: { name: 'Admin', description: 'Also manages members, providers, connectors and settings.' },
  owner: { name: 'Owner', description: 'Like an admin, and decides who else is an owner.' },
};

export const INVITATION_STATUS: Record<InvitationStatus, { name: string; variant: BadgeProps['variant'] }> = {
  pending: { name: 'Pending', variant: 'info' },
  accepted: { name: 'Accepted', variant: 'success' },
  revoked: { name: 'Revoked', variant: 'outline' },
  expired: { name: 'Expired', variant: 'outline' },
};

/** The roles that somebody can hand out: none above their own. */
export const rolesUpTo = (own: Role): Role[] =>
  Role.options.filter((role) => Role.options.indexOf(role) <= Role.options.indexOf(own));

/**
 * Why nobody with the role `own` can change or remove this member, or null. `all`: every member, or
 * undefined when only some are known; then the API is the one to say no.
 */
export function whyKept(own: Role, target: Member, all: readonly Member[] | undefined): string | null {
  if (target.role === 'owner' && own !== 'owner') return 'Only an owner can change this.';
  if (!all) return null;
  const count = (...roles: Role[]) => all.filter(({ role }) => roles.includes(role)).length;
  if (target.role === 'owner' && count('owner') === 1) return 'The last owner has to stay one.';
  if (target.role === 'admin' && count('admin', 'owner') === 1)
    return 'The last administrator has to stay one.';
  return null;
}
