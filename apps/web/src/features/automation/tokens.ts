import { type ApiTokenView, PROJECT_TOKEN_SCOPES, Role, TokenScope } from '@yoke/contracts';

interface ScopeText {
  label: string;
  description: string;
  /** The least role that has the permission, as in the table of `packages/domain`. The API decides. */
  role: Role;
}

/** What each scope lets a program do. A new scope in the contract does not compile without words here. */
export const SCOPES: Record<TokenScope, ScopeText> = {
  'session.create': {
    label: 'Start sessions',
    description:
      'Start sessions with the default account of a harness. Sessions use machine hours and model usage.',
    role: 'member',
  },
  'session.message': {
    label: 'Send messages',
    description: 'Write to its own sessions, and stop a turn.',
    role: 'member',
  },
  'session.read_own': {
    label: 'Read its own sessions',
    description: 'Read the conversations it owns, and wait for answers.',
    role: 'viewer',
  },
  'session.end': {
    label: 'End sessions',
    description: 'End its own sessions, which destroys their machines.',
    role: 'member',
  },
  'session.delete': {
    label: 'Delete sessions',
    description: 'Delete its own sessions for good, with their machines and conversations.',
    role: 'member',
  },
  'session.delete_all': {
    label: 'Delete everybody’s sessions',
    description:
      'Delete every session in the organization, or in the one project, for good. This cannot be undone.',
    role: 'admin',
  },
  'approval.answer': {
    label: 'Answer approvals',
    description: 'Allow or deny what an agent asks to do. No person looks at it then.',
    role: 'member',
  },
  'session.read_all': {
    label: 'Read everybody’s sessions',
    description: 'Read every conversation in the organization, or in the one project.',
    role: 'admin',
  },
  'project.read': {
    label: 'List projects',
    description: 'Read the names and IDs of projects. Starting a session needs an ID.',
    role: 'viewer',
  },
  'harness_account.use': {
    label: 'Choose harness accounts',
    description: 'List harness accounts and pools, and name one for a session.',
    role: 'member',
  },
  'connector.use': {
    label: 'Use connectors',
    description: 'List connectors, and give them to its sessions.',
    role: 'member',
  },
  'skill.use': {
    label: 'Use skills',
    description: 'List skills, and give them to its sessions.',
    role: 'member',
  },
  'plugin.use': {
    label: 'Use plugins',
    description: 'List plugins, and give them to its sessions.',
    role: 'member',
  },
  'git_account.use': {
    label: 'Use repositories',
    description: 'List your repositories, and start sessions that work in them with your git account.',
    role: 'member',
  },
  'repository.change': {
    label: 'Commit and push',
    description:
      'In the repositories of its own sessions: look at changes, commit, push and open pull requests, with your git account.',
    role: 'member',
  },
  'org.read': {
    label: 'Read the organization',
    description: 'Read what the organization is called and what is set up in it.',
    role: 'viewer',
  },
  'settings.read': {
    label: 'Read settings',
    description: 'Read limits and defaults, and how they changed.',
    role: 'viewer',
  },
  'usage.read': { label: 'Read usage', description: 'Read machine hours and the budget.', role: 'admin' },
  'audit.read': {
    label: 'Read the audit log',
    description: 'Read who did what in the organization.',
    role: 'admin',
  },
};

export const SCOPE_GROUPS: { title: string; scopes: TokenScope[] }[] = [
  {
    title: 'Sessions',
    scopes: [
      'session.create',
      'session.message',
      'session.read_own',
      'session.end',
      'session.delete',
      'approval.answer',
      'session.read_all',
      'session.delete_all',
    ],
  },
  {
    title: 'What sessions use',
    scopes: [
      'project.read',
      'harness_account.use',
      'connector.use',
      'skill.use',
      'plugin.use',
      'git_account.use',
      'repository.change',
    ],
  },
  { title: 'Organization', scopes: ['org.read', 'settings.read', 'usage.read', 'audit.read'] },
];

/** Enough to start a session, talk to it and end it. */
export const CONVERSATION_SCOPES: readonly TokenScope[] = [
  'project.read',
  'session.create',
  'session.message',
  'session.read_own',
  'session.end',
];

export interface TokenLimits {
  /** Of the token: the person's own, or the one chosen for a service token. */
  role: Role;
  /** Empty for the whole organization. */
  projectId: string;
}

/** Why a token with these limits cannot have the scope, or null. */
export function scopeProblem(scope: TokenScope, { role, projectId }: TokenLimits): string | null {
  const needs = SCOPES[scope].role;
  if (Role.options.indexOf(role) < Role.options.indexOf(needs)) return `needs the ${needs} role`;
  if (projectId !== '' && !PROJECT_TOKEN_SCOPES.includes(scope)) return 'not for a single project';
  return null;
}

/** What is left of a choice within the limits, in the order of the contract. */
export const usableScopes = (chosen: readonly TokenScope[], limits: TokenLimits): TokenScope[] =>
  TokenScope.options.filter((scope) => chosen.includes(scope) && scopeProblem(scope, limits) === null);

const USUAL_LIFETIME_DAYS = 90;
export const suggestedLifetime = (longest: number | null) =>
  Math.min(USUAL_LIFETIME_DAYS, longest ?? Infinity);

export const splitByStatus = (tokens: readonly ApiTokenView[]) => ({
  working: tokens.filter(({ status }) => status === 'active'),
  ended: tokens.filter(({ status }) => status !== 'active'),
});

/** Commands to try a token with. The token itself never goes in here. */
export const curlExample = (origin: string, slug: string) =>
  `TOKEN=yk_…   # your token
curl -sS "${origin}/api/v1/orgs/${slug}/projects" -H "Authorization: Bearer $TOKEN"`;

export const mcpExample = (origin: string) =>
  `TOKEN=yk_…   # your token
claude mcp add --transport http yoke "${origin}/mcp/v1/manage" --header "Authorization: Bearer $TOKEN"`;
