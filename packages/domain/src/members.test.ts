import type { Role } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { canInvite, checkMemberChange } from './members.ts';

it.each<[string, Role, Role, Role | null, Role[], string | undefined]>([
  ['an admin promotes a member', 'admin', 'member', 'admin', ['admin', 'member'], undefined],
  ['an admin removes a viewer', 'admin', 'viewer', null, ['admin', 'viewer'], undefined],
  ['a member changes nobody', 'member', 'viewer', 'member', ['member', 'viewer'], 'forbidden'],
  ['only owners make owners', 'admin', 'member', 'owner', ['admin', 'member', 'owner'], 'only_owners'],
  ['only owners demote owners', 'admin', 'owner', 'member', ['admin', 'owner', 'owner'], 'only_owners'],
  ['only owners remove owners', 'admin', 'owner', null, ['admin', 'owner', 'owner'], 'only_owners'],
  ['an owner demotes another', 'owner', 'owner', 'member', ['owner', 'owner'], undefined],
  ['an admin repeats a role', 'admin', 'admin', 'admin', ['admin', 'admin'], undefined],
])('%s', (_name, actor, target, next, roles, problem) => {
  const result = checkMemberChange({ userId: 'a', role: actor }, { userId: 'b', role: target }, next, roles);
  expect(result.ok ? undefined : result.error).toBe(problem);
});

it.each<[string, Role, Role | null, Role[], string | undefined]>([
  ['an admin cannot make themselves owner', 'admin', 'owner', ['admin', 'owner'], 'own_role_up'],
  ['the last owner stays', 'owner', 'admin', ['owner', 'admin'], 'last_owner'],
  ['the last owner cannot leave', 'owner', null, ['owner', 'admin'], 'last_owner'],
  ['the last admin stays', 'admin', 'member', ['admin', 'member'], 'last_admin'],
  ['the last admin cannot leave', 'admin', null, ['admin', 'member'], 'last_admin'],
  ['an admin steps down', 'admin', 'member', ['admin', 'admin'], undefined],
])('about oneself: %s', (_name, role, next, roles, problem) => {
  const self = { userId: 'a', role };
  const result = checkMemberChange(self, self, next, roles);
  expect(result.ok ? undefined : result.error).toBe(problem);
});

it('invites up to the own role', () => {
  const invites = (role: Role, to: Role) => canInvite({ userId: 'a', role }, to);
  expect([invites('admin', 'admin'), invites('admin', 'owner'), invites('owner', 'owner')]).toEqual([
    true,
    false,
    true,
  ]);
  expect(invites('member', 'viewer')).toBe(false);
});
