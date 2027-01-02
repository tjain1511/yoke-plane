import type { ResolvedSettings } from './settings.ts';

/** The setting that keeps the token of a person's GitHub connection out of a session, or null. */
export function githubTokenDenial(
  settings: ResolvedSettings,
): { setting: 'git.machineToken' | 'git.repositoryAccess' | 'git.allowedOwners' } | null {
  if (!settings['git.machineToken'].value) return { setting: 'git.machineToken' };
  // The token reaches whatever the person does, and nobody can look at each use of it. So it must not pass by a
  // limit that somebody set. `selected` alone is what applies when nobody said anything, which is no limit.
  const access = settings['git.repositoryAccess'];
  const isChosen = access.source !== 'platform' || access.lockedBy !== undefined || access.cap !== undefined;
  if (access.value === 'selected' && isChosen) return { setting: 'git.repositoryAccess' };
  if (settings['git.allowedOwners'].value.length > 0) return { setting: 'git.allowedOwners' };
  return null;
}
