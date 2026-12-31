import {
  ChartColumn,
  FolderGit2,
  Key,
  KeyRound,
  Layers,
  LayoutDashboard,
  Link2,
  type LucideIcon,
  Plug,
  Puzzle,
  Radio,
  ScrollText,
  Server,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Users,
  Webhook,
} from 'lucide-react';
import type { accessOf } from '../../lib/access.ts';

type Access = ReturnType<typeof accessOf>;

interface Page {
  to: string;
  label: string;
  /** What is inside, in a few words. */
  description: string;
  /** Other words that people look for. */
  keywords?: string;
  icon: LucideIcon;
  needs?: keyof Access;
}

export const SETTINGS = {
  to: '/o/$orgSlug/settings',
  label: 'Overview',
  description: 'Which agents can run here',
  keywords: 'harnesses',
  icon: LayoutDashboard,
} as const satisfies Page;

const GROUPS = [
  {
    title: 'You',
    pages: [
      {
        to: '/o/$orgSlug/settings/git',
        label: 'Git accounts',
        description: 'Repositories your sessions can work in',
        keywords: 'github gitlab repository app token clone push',
        icon: FolderGit2,
        needs: 'useGitAccounts',
      },
      {
        to: '/o/$orgSlug/settings/ssh-keys',
        label: 'SSH keys',
        description: 'Your own editor and terminal in a session',
        keywords: 'public key terminal editor',
        icon: Terminal,
        needs: 'openAccess',
      },
    ],
  },
  {
    title: 'Agents',
    pages: [
      {
        to: '/o/$orgSlug/settings/harness-accounts',
        label: 'Harness accounts',
        description: 'Logins and API keys that agents use',
        keywords: 'claude code codex antigravity subscription login api key limits plan',
        icon: KeyRound,
        needs: 'useHarnessAccounts',
      },
      {
        to: '/o/$orgSlug/settings/automation/pools',
        label: 'Account pools',
        description: 'Shared accounts that take turns',
        keywords: 'rotation api keys',
        icon: Layers,
        needs: 'manageOwnTokens',
      },
      {
        to: '/o/$orgSlug/settings/connectors',
        label: 'Connectors',
        description: 'MCP servers and what needs approval',
        keywords: 'mcp tools approval oauth',
        icon: Plug,
        needs: 'useConnectors',
      },
      {
        to: '/o/$orgSlug/settings/skills',
        label: 'Skills',
        description: 'Instructions that agents read when needed',
        icon: Sparkles,
        needs: 'useSkills',
      },
      {
        to: '/o/$orgSlug/settings/plugins',
        label: 'Plugins',
        description: 'Skills and connectors from a repository',
        icon: Puzzle,
        needs: 'usePlugins',
      },
    ],
  },
  {
    title: 'Compute',
    pages: [
      {
        to: '/o/$orgSlug/settings/providers',
        label: 'Compute providers',
        description: 'Where the machines come from',
        keywords: 'aws ec2 daytona railway machines region image',
        icon: Server,
      },
      {
        to: '/o/$orgSlug/settings/secrets',
        label: 'Connections',
        description: 'Clouds, secrets and networks for sessions',
        keywords: 'aws vault secrets environment variables wireguard vpn network',
        icon: Link2,
        needs: 'useSecrets',
      },
    ],
  },
  {
    title: 'Automation',
    pages: [
      {
        to: '/o/$orgSlug/settings/automation/tokens',
        label: 'API tokens',
        description: 'For scripts and agents of your own',
        keywords: 'personal service token mcp curl',
        icon: Key,
        needs: 'manageOwnTokens',
      },
      {
        to: '/o/$orgSlug/settings/automation/webhooks',
        label: 'Webhooks',
        description: 'Other systems start sessions',
        keywords: 'incoming trigger github issue',
        icon: Webhook,
        needs: 'manageAutomation',
      },
      {
        to: '/o/$orgSlug/settings/automation/events',
        label: 'Events',
        description: 'Tell other systems what happens',
        keywords: 'outgoing subscription notification',
        icon: Radio,
        needs: 'manageAutomation',
      },
    ],
  },
  {
    title: 'Organization',
    pages: [
      {
        to: '/o/$orgSlug/settings/members',
        label: 'Members',
        description: 'People, roles and invitations',
        keywords: 'invite user role',
        icon: Users,
      },
      {
        to: '/o/$orgSlug/settings/rules',
        label: 'Rules and limits',
        description: 'What sessions may do, and for how long',
        keywords: 'policy budget lifetime idle permission',
        icon: SlidersHorizontal,
      },
      {
        to: '/o/$orgSlug/settings/usage',
        label: 'Usage',
        description: 'Tokens, machine time and cost',
        keywords: 'cost spend budget',
        icon: ChartColumn,
      },
      {
        to: '/o/$orgSlug/audit',
        label: 'Audit log',
        description: 'Who did what, and when',
        keywords: 'history security',
        icon: ScrollText,
        needs: 'readAudit',
      },
    ],
  },
] as const satisfies { title: string; pages: Page[] }[];

export type SettingsPageEntry = (typeof GROUPS)[number]['pages'][number];

/** The pages that the person can use, by group. A group without any is left out. */
export const settingsGroups = (access: Access): { title: string; pages: SettingsPageEntry[] }[] =>
  GROUPS.map(({ title, pages }) => ({
    title,
    pages: (pages as readonly SettingsPageEntry[]).filter((page) => !('needs' in page) || access[page.needs]),
  })).filter(({ pages }) => pages.length > 0);

/** The same without groups, in the order of the navigation. */
export const settingsPages = (access: Access) => settingsGroups(access).flatMap(({ pages }) => pages);

export type SettingsParent = typeof SETTINGS | SettingsPageEntry;

/**
 * Where the way back of a page leads: from what a list opened to the list, from there to the settings.
 * Undefined outside of the settings, null on their first page.
 */
export function settingsParent(pathname: string, orgSlug: string): SettingsParent | null | undefined {
  const path = pathname.replace(/\/$/, '');
  const at = ({ to }: { to: string }) => to.replace('$orgSlug', orgSlug);
  if (path === at(SETTINGS)) return null;
  for (const page of GROUPS.flatMap(({ pages }): readonly SettingsPageEntry[] => pages)) {
    if (path === at(page)) return SETTINGS;
    if (path.startsWith(`${at(page)}/`)) return page;
  }
  return path.startsWith(`${at(SETTINGS)}/`) ? SETTINGS : undefined;
}

/** Whether every word is somewhere in the texts. */
export const matchesWords = (words: string, ...texts: (string | undefined)[]) => {
  const text = texts.join(' ').toLowerCase();
  return words
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
};
