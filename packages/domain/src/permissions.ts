import type { Role } from '@yoke/contracts';

/** Every action the product authorises. UI, API, webhooks and the MCP endpoint all use this table. */
export const PERMISSIONS = [
  'org.read',
  'project.read',
  'project.manage',
  'session.read_own',
  'session.read_all',
  'session.create',
  'session.message',
  'session.end',
  /** For good, with everything in it. The caller's own. */
  'session.delete',
  /** The same for everybody's. */
  'session.delete_all',
  /** A terminal or a port of the session's machine (ADR 0018). */
  'session.access',
  /** The files and the history on the machine of a session of the caller's own, and deleting its artifacts. */
  'workspace.read',
  /** Committing, pushing and pull requests in the repository of a session of the caller's own. */
  'repository.change',
  /** Ending the access that somebody else has. */
  'access.manage',
  'approval.answer',
  'audit.read',
  'provider.manage',
  'harness_account.use',
  /** The caller's own logins. */
  'harness_account.manage_own',
  'harness_account.manage',
  'connector.use',
  /** The caller's own connectors, their credentials and their own rules. */
  'connector.manage_own',
  'connector.manage_shared',
  /** Skills in the caller's own sessions. */
  'skill.use',
  /** The caller's own skills. */
  'skill.manage_own',
  /** Those of the organization and of its projects. */
  'skill.manage_shared',
  /** Plugins, by the same rules as skills. */
  'plugin.use',
  'plugin.manage_own',
  'plugin.manage_shared',
  /** Bindings that an admin offers for the caller's own sessions. */
  'secret_source.use',
  /** The caller's own connections, and what the caller's own sessions get from them. */
  'secret_source.manage_own',
  /** Where secrets of sessions come from, and which sessions get them. */
  'secret_source.manage',
  /** Sessions in repositories that the caller's git accounts reach, and lists of those. */
  'git_account.use',
  /** Connecting and disconnecting the caller's own git accounts. */
  'git_account.manage_own',
  /** Who has connected one. Never the credential. */
  'git_account.read_all',
  /** The App with which people connect. */
  'git_app.manage',
  'settings.read',
  /** The caller's own user scope. */
  'settings.write_own',
  /** The organization and its projects. */
  'settings.manage',
  'member.manage',
  'usage.read',
  /** The caller's own API tokens. */
  'token.manage_own',
  /** The organization's service tokens, and revoking anybody's. */
  'token.manage',
  /** Webhooks in both directions. */
  'automation.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const VIEWER: readonly Permission[] = ['org.read', 'project.read', 'session.read_own', 'settings.read'];
const MEMBER: readonly Permission[] = [
  ...VIEWER,
  'session.create',
  'session.message',
  'session.end',
  'session.delete',
  'session.access',
  'workspace.read',
  'repository.change',
  'approval.answer',
  'harness_account.use',
  'harness_account.manage_own',
  'connector.use',
  'connector.manage_own',
  'skill.use',
  'skill.manage_own',
  'plugin.use',
  'plugin.manage_own',
  'secret_source.use',
  'secret_source.manage_own',
  'git_account.use',
  'git_account.manage_own',
  'settings.write_own',
  'token.manage_own',
];
const ADMIN: readonly Permission[] = [
  ...MEMBER,
  'project.manage',
  'session.read_all',
  'session.delete_all',
  'access.manage',
  'audit.read',
  'provider.manage',
  'harness_account.manage',
  'connector.manage_shared',
  'skill.manage_shared',
  'plugin.manage_shared',
  'secret_source.manage',
  'git_account.read_all',
  'git_app.manage',
  'settings.manage',
  'member.manage',
  'usage.read',
  'token.manage',
  'automation.manage',
];

const GRANTS: Record<Role, ReadonlySet<Permission>> = {
  viewer: new Set(VIEWER),
  member: new Set(MEMBER),
  admin: new Set(ADMIN),
  owner: new Set(ADMIN),
};

export const can = (role: Role, permission: Permission): boolean => GRANTS[role].has(permission);

export interface Actor {
  userId: string;
  role: Role;
  /** Set when an API token acts: it can only do what is in here, and what its role allows. */
  scopes?: ReadonlySet<Permission> | undefined;
  /** The only project an API token may touch. */
  onlyProjectId?: string | undefined;
}

/** `can` for somebody who may hold a token instead of their whole role. Use it for every check. */
export const allows = (actor: Pick<Actor, 'role' | 'scopes'>, permission: Permission): boolean =>
  can(actor.role, permission) && (actor.scopes?.has(permission) ?? true);

/** Whether the actor may touch this project at all. */
export const reachesProject = ({ onlyProjectId }: Pick<Actor, 'onlyProjectId'>, projectId: string): boolean =>
  onlyProjectId === undefined || onlyProjectId === projectId;

/**
 * Sessions belong to their owner; admins may read all sessions in the organization. `write` is the
 * permission that a change needs.
 */
export function canAccessSession(
  actor: Actor,
  session: { ownerUserId: string; projectId: string },
  write: Permission | false,
): boolean {
  if (!reachesProject(actor, session.projectId)) return false;
  if (session.ownerUserId === actor.userId)
    return allows(actor, write === false ? 'session.read_own' : write);
  return write === false && allows(actor, 'session.read_all');
}

/** The only change that admins may make to the sessions of others, because they answer for what machines cost. */
export const canDeleteSession = (
  actor: Actor,
  session: { ownerUserId: string; projectId: string },
): boolean =>
  reachesProject(actor, session.projectId) &&
  allows(actor, session.ownerUserId === actor.userId ? 'session.delete' : 'session.delete_all');
