import {
  type CommitAuthor,
  type GitAccountAuth,
  type GitHostKind,
  GitRef,
  type SessionRepository,
  type SettingKey,
  type SettingScope,
} from '@yoke/contracts';
import type { ResolvedSettings } from './settings.ts';

const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Whether the list has this owner, or a group that it is in. Hosts do not tell capital letters apart.
 */
export const coversGitOwner = (owners: readonly string[], item: string): boolean =>
  owners.some((owner) => sameText(owner, item) || item.toLowerCase().startsWith(`${owner.toLowerCase()}/`));

/** Everything before the last part of the name. */
export const ownerOf = (fullName: string): string => fullName.slice(0, fullName.lastIndexOf('/'));

/** Whether two names or paths of a git address mean the same repository. */
export function isSameRepository(a: string, b: string): boolean {
  const plain = (name: string) => name.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  return sameText(plain(a), plain(b));
}

export interface GitUse {
  host: GitHostKind;
  /** Null: without an account. */
  auth: GitAccountAuth | null;
  /** Left out when it is about the account and not about one repository. */
  fullName?: string;
}

/** The setting that is in the way of using a repository like this, and the scope that decided it. */
export function gitDenial(
  settings: Pick<
    ResolvedSettings,
    'git.enabledHosts' | 'git.allowPersonalTokens' | 'git.allowPublicUrls' | 'git.allowedOwners'
  >,
  { host, auth, fullName }: GitUse,
): { setting: SettingKey; scope: SettingScope } | undefined {
  const denied = (setting: keyof typeof settings) => ({ setting, scope: settings[setting].source });
  if (!settings['git.enabledHosts'].value.includes(host)) return denied('git.enabledHosts');
  if (auth === 'token' && !settings['git.allowPersonalTokens'].value)
    return denied('git.allowPersonalTokens');
  if (auth === null && !settings['git.allowPublicUrls'].value) return denied('git.allowPublicUrls');
  const owners = settings['git.allowedOwners'].value;
  if (
    fullName !== undefined &&
    owners.length > 0 &&
    !coversGitOwner(owners, `${host}/${ownerOf(fullName)}`)
  ) {
    return denied('git.allowedOwners');
  }
  return undefined;
}

/**
 * What a machine without the repository checks out: where the last one was, which may never have been
 * pushed, or else what was asked for.
 */
export function refToClone({
  requestedRef,
  branch,
  commit,
}: Pick<SessionRepository, 'requestedRef' | 'branch' | 'commit'>): {
  ref: string | null;
  fallbackRef: string | null;
} {
  return { ref: branch ?? commit ?? requestedRef, fallbackRef: requestedRef };
}

/** Tells sessions apart. The start of an ID is its time, which sessions of one minute share. */
export const shortId = (sessionId: string): string => sessionId.replaceAll('-', '').slice(-8);

const MAX_SLUG = 40;

/** A title as a part of a name: small letters, digits and hyphens. Empty when nothing is left of it. */
export function slugOf(title: string): string {
  const words = title
    .normalize('NFKD')
    .replaceAll(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '');
  let slug = '';
  for (const word of words) {
    const longer = slug === '' ? word.slice(0, MAX_SLUG) : `${slug}-${word}`;
    if (longer.length > MAX_SLUG) break;
    slug = longer;
  }
  return slug;
}

/** The branch of a new session. The title may change later, the branch does not. */
export function workBranchName(pattern: string, session: { id: string; title: string }): string {
  const id = shortId(session.id);
  const name = pattern
    .replaceAll('{id}', id)
    .replaceAll('{title}', slugOf(session.title))
    // Around a title that left nothing.
    .replaceAll(/[-_.]+(?=\/|$)/g, '')
    .replaceAll(/\/{2,}/g, '/');
  return GitRef.safeParse(name).success ? name : `yoke/${id}`;
}

/** Whom commits are attributed to: what the settings say, and for the rest the git account. */
export function commitAuthor(
  settings: Pick<ResolvedSettings, 'git.commitName' | 'git.commitEmail'>,
  account: CommitAuthor | null,
): CommitAuthor | null {
  const name = settings['git.commitName'].value ?? account?.name;
  const email = settings['git.commitEmail'].value ?? account?.email;
  return name === undefined || email === undefined ? null : { name, email };
}
