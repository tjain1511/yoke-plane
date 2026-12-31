import type { accessOf } from '../../lib/access.ts';

type Access = ReturnType<typeof accessOf>;

const PAGES = [
  { to: '/o/$orgSlug/settings', label: 'Overview' },
  { to: '/o/$orgSlug/settings/providers', label: 'Compute providers' },
  { to: '/o/$orgSlug/settings/harness-accounts', label: 'Harness accounts', needs: 'useHarnessAccounts' },
  { to: '/o/$orgSlug/settings/connectors', label: 'Connectors', needs: 'useConnectors' },
  { to: '/o/$orgSlug/settings/skills', label: 'Skills', needs: 'useSkills' },
  { to: '/o/$orgSlug/settings/plugins', label: 'Plugins', needs: 'usePlugins' },
  { to: '/o/$orgSlug/settings/git', label: 'Git accounts', needs: 'useGitAccounts' },
  { to: '/o/$orgSlug/settings/ssh-keys', label: 'SSH keys', needs: 'openAccess' },
  { to: '/o/$orgSlug/settings/secrets', label: 'Connections', needs: 'useSecrets' },
  { to: '/o/$orgSlug/settings/rules', label: 'Rules and limits' },
  { to: '/o/$orgSlug/settings/usage', label: 'Usage' },
  { to: '/o/$orgSlug/settings/members', label: 'Members' },
  { to: '/o/$orgSlug/settings/automation', label: 'Automation', needs: 'manageOwnTokens' },
] as const satisfies { to: string; label: string; needs?: keyof Access }[];

/** The pages of the settings that the person can use, in the order of the navigation there. */
export const settingsPages = (access: Access) =>
  PAGES.filter((page) => !('needs' in page) || access[page.needs]);
