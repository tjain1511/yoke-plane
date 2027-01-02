import { Role, type Session } from '@yoke/contracts';

/**
 * What to offer a person. The API decides what they may do, with the permission table in
 * `packages/domain`, which this app may not import; the names on the right are its permissions.
 */
const atLeast = (role: Role, minimum: Role) => Role.options.indexOf(role) >= Role.options.indexOf(minimum);

export const accessOf = (role: Role) => ({
  createSessions: atLeast(role, 'member'), // session.create
  openAccess: atLeast(role, 'member'), // session.access
  readAllSessions: atLeast(role, 'admin'), // session.read_all
  manageProjects: atLeast(role, 'admin'), // project.manage
  manageProviders: atLeast(role, 'admin'), // provider.manage
  useHarnessAccounts: atLeast(role, 'member'), // harness_account.use
  manageHarnessAccounts: atLeast(role, 'admin'), // harness_account.manage
  useConnectors: atLeast(role, 'member'), // connector.use
  manageSharedConnectors: atLeast(role, 'admin'), // connector.manage_shared
  useSkills: atLeast(role, 'member'), // skill.use, skill.manage_own
  manageSharedSkills: atLeast(role, 'admin'), // skill.manage_shared
  usePlugins: atLeast(role, 'member'), // plugin.use, plugin.manage_own
  manageSharedPlugins: atLeast(role, 'admin'), // plugin.manage_shared
  readAudit: atLeast(role, 'admin'), // audit.read
  changeOwnSettings: atLeast(role, 'member'), // settings.write_own
  manageSettings: atLeast(role, 'admin'), // settings.manage
  manageMembers: atLeast(role, 'admin'), // member.manage
  readAllUsage: atLeast(role, 'admin'), // usage.read
  manageOwnTokens: atLeast(role, 'member'), // token.manage_own
  manageTokens: atLeast(role, 'admin'), // token.manage
  manageAutomation: atLeast(role, 'admin'), // automation.manage
  useSecrets: atLeast(role, 'member'), // secret_source.use, secret_source.manage_own
  manageSecrets: atLeast(role, 'admin'), // secret_source.manage
  useGitAccounts: atLeast(role, 'member'), // git_account.use, git_account.manage_own
  readAllGitAccounts: atLeast(role, 'admin'), // git_account.read_all
  manageGitApp: atLeast(role, 'admin'), // git_app.manage
});

/** Writing to a session (messages, approvals, ending it) is for its owner; admins only read and delete others'. */
export type SessionAccess = 'write' | 'viewer' | 'not_owner';

export function sessionAccess(
  role: Role,
  userId: string,
  session: Pick<Session, 'ownerUserId'>,
): SessionAccess {
  if (!atLeast(role, 'member')) return 'viewer';
  return session.ownerUserId === userId ? 'write' : 'not_owner';
}
