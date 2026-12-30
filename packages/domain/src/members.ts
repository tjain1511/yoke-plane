import type { Role } from '@yoke/contracts';
import { type Actor, can } from './permissions.ts';
import { err, ok, type Result } from './result.ts';

export type MemberProblem = 'forbidden' | 'own_role_up' | 'only_owners' | 'last_owner' | 'last_admin';

const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

/** Whether `actor` may give a member another role, or with `next` null remove them. */
export function checkMemberChange(
  actor: Actor,
  target: Actor,
  next: Role | null,
  /** Every member's role, the target's included. */
  roles: readonly Role[],
): Result<undefined, MemberProblem> {
  if (!can(actor.role, 'member.manage')) return err('forbidden');
  if (next && actor.userId === target.userId && RANK[next] > RANK[actor.role]) return err('own_role_up');
  if ((target.role === 'owner' || next === 'owner') && actor.role !== 'owner') return err('only_owners');
  if (next === target.role) return ok(undefined);
  const count = (matches: (role: Role) => boolean) => roles.filter(matches).length;
  if (target.role === 'owner' && count((role) => role === 'owner') === 1) return err('last_owner');
  const manages = (role: Role | null) => role !== null && can(role, 'member.manage');
  if (manages(target.role) && !manages(next) && count(manages) === 1) return err('last_admin');
  return ok(undefined);
}

/** An invitation hands out a role like a change does. */
export const canInvite = (actor: Actor, role: Role): boolean =>
  can(actor.role, 'member.manage') && RANK[role] <= RANK[actor.role];
