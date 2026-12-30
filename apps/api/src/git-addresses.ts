import type { GitHostKind, GitRepository, ResolvedGitAddress } from '@yoke/contracts';
import type { GitAccount, TenantScope } from '@yoke/db';
import { type GitAccess, GitHostError, type RepositoryAddress } from '@yoke/git-hosts';
import type { GitAccounts } from './git-accounts.ts';

export interface AddressSearch {
  address: string;
  /** Where `owner/name` is. Undefined: at any host. */
  host?: GitHostKind | undefined;
  hosts: readonly GitHostKind[];
  /** In the order in which they are tried. */
  accounts: readonly GitAccount[];
  publicAllowed: boolean;
  /** Throws when the settings do not allow the repository, whoever reads it. */
  requireAllowed: (host: GitHostKind, fullName: string) => void;
}

/**
 * Finds the repository that somebody typed or pasted: with each account of theirs, and then as anybody.
 * Rejects with a `GitHostError` that says why there is none.
 */
export async function resolveAddress(
  git: GitAccounts,
  tenant: TenantScope,
  { address, host: wanted, hosts, accounts, publicAllowed, requireAllowed }: AddressSearch,
): Promise<ResolvedGitAddress> {
  const parsed = hosts.flatMap((host) => {
    const found = git.host(host).parseAddress(address);
    return found ? [{ host, ...found }] : [];
  });
  // Only `owner/name` can be at several hosts.
  const places = parsed.length > 1 && wanted ? parsed.filter(({ host }) => host === wanted) : parsed;
  if (places.length === 0) {
    const names = hosts.map((host) => git.host(host).name).join(' or ');
    throw new GitHostError('address_unknown', `this is not the address of a repository at ${names}`);
  }
  // What the host said to the first account that it told more than "not found".
  let why: GitHostError | undefined;
  for (const place of places) {
    requireAllowed(place.host, place.fullName);
    for (const account of accounts.filter(({ host }) => host === place.host)) {
      try {
        const repository = await git.repository(tenant, account, place.fullName);
        if (!repository) continue;
        requireAllowed(place.host, repository.fullName);
        const ref = await refOf(git, tenant, account, repository, place.at);
        return { host: place.host, repository, accountId: account.id, ref };
      } catch (error) {
        if (!(error instanceof GitHostError)) throw error;
        why ??= error;
      }
    }
    if (publicAllowed) {
      const found = await git.host(place.host).gitAccess(place.fullName, null, 'read');
      if (found) {
        requireAllowed(place.host, found.fullName);
        return {
          host: place.host,
          repository: publicRepository(found),
          accountId: null,
          ref: refAmong(found.branches, place.at),
        };
      }
    }
  }
  const [{ fullName } = { fullName: address }] = places;
  throw (
    why ??
    new GitHostError(
      'no_access',
      accounts.length === 0
        ? `${fullName} is not public, or does not exist; connect an account that may read it`
        : `${fullName} does not exist, or none of your accounts may read it`,
    )
  );
}

const publicRepository = ({ fullName, defaultBranch }: GitAccess): GitRepository => ({
  fullName,
  private: false,
  defaultBranch: defaultBranch ?? 'main',
  description: null,
  pushedAt: null,
  archived: false,
  fork: false,
  canPush: false,
});

/** The longest branch that the path begins with, since branches have slashes too. */
function refAmong(branches: readonly string[], at: RepositoryAddress['at']): string | null {
  if (at?.kind === 'commit') return at.commit;
  if (at?.kind !== 'path') return null;
  const matching = branches.filter((name) => at.path === name || at.path.startsWith(`${name}/`));
  const [longest] = matching.sort((a, b) => b.length - a.length);
  // Maybe a tag, or one of very many branches.
  return longest ?? at.path.split('/')[0] ?? null;
}

async function refOf(
  git: GitAccounts,
  tenant: TenantScope,
  account: GitAccount,
  { fullName }: GitRepository,
  at: RepositoryAddress['at'],
): Promise<string | null> {
  const branches = async (query: string) => {
    const { items } = await git.branches(tenant, account, { repository: fullName, query, limit: 100 });
    return items.map(({ name }) => name);
  };
  if (at?.kind === 'pull') {
    // The token may not see pull requests, and the branch may be in a fork.
    const pull = await git.getPullRequest(tenant, account, fullName, at.number).catch((error: unknown) => {
      if (error instanceof GitHostError) return undefined;
      throw error;
    });
    return pull && (await branches(pull.head)).includes(pull.head) ? pull.head : null;
  }
  if (at?.kind === 'path') return refAmong(await branches(at.path.split('/')[0] ?? ''), at);
  return refAmong([], at);
}
