import type { ComputeKind, HarnessKind } from '@yoke/contracts';
import { err, ok, type Result } from './result.ts';

/** What a compute provider said about its machines. Stored as JSON, so nothing about it is certain. */
export interface MachineOffer {
  isolation?: unknown;
  /** The harness CLIs its machines are known to have. Null or absent when nobody can tell. */
  harnesses?: unknown;
}

/** Why a session cannot run on such machines, or null when it can. Never settles for less isolation. */
export function sessionIncompatibility(
  offer: MachineOffer,
  { harness, allowProcessIsolation }: { harness: HarnessKind; allowProcessIsolation: boolean },
): string | null {
  switch (offer.isolation) {
    case 'vm':
    case 'microvm':
      break;
    case 'process':
      if (allowProcessIsolation) break;
      return 'the provider does not isolate sessions and only runs in development';
    default:
      return 'it is not known how the provider isolates sessions; validate the profile first';
  }
  // The fake harness is part of the runtime itself.
  if (harness !== 'fake' && Array.isArray(offer.harnesses) && !offer.harnesses.includes(harness)) {
    return `machines of this provider profile do not have the ${harness} harness; add it to the profile, or use an image that contains it`;
  }
  return null;
}

export interface OfferedProfile {
  id: string;
  kind: ComputeKind;
  /** Null: for every project. */
  projectId: string | null;
  disabled: boolean;
  capabilities: MachineOffer;
}
export interface ProfileWish {
  projectId: string | undefined;
  harness: HarnessKind;
  allowProcessIsolation: boolean;
}

/** Why a session cannot use a provider profile, or null when it can. The rules of a tenant come on top. */
export function profileProblem(profile: OfferedProfile, wish: ProfileWish): string | null {
  if (profile.disabled) return 'the provider profile is disabled';
  if (profile.projectId !== null && profile.projectId !== wish.projectId) {
    return 'the provider profile belongs to another project';
  }
  return sessionIncompatibility(profile.capabilities, wish);
}

/**
 * The provider profile of a session that names none: the default of the settings, else the only one that
 * fits. Among several, the one that runs on this machine, which costs nothing and only exists in
 * development. Otherwise somebody has to choose, because where code runs is not to be guessed.
 */
export function defaultProfile<Profile extends OfferedProfile>(
  profiles: readonly Profile[],
  wish: ProfileWish,
  { allowedIds, defaultId }: { allowedIds: readonly string[]; defaultId: string | null },
): Result<Profile, 'none' | 'several'> {
  const usable = profiles.filter(
    (profile) =>
      (allowedIds.length === 0 || allowedIds.includes(profile.id)) && profileProblem(profile, wish) === null,
  );
  const [first, ...others] = usable;
  if (!first) return err('none');
  const chosen =
    usable.find(({ id }) => id === defaultId) ??
    (others.length === 0 ? first : usable.find(({ kind }) => kind === 'local'));
  return chosen ? ok(chosen) : err('several');
}

/** Where a version of a provider profile stands. Only a `valid` one may be enabled. */
export function profileState({
  validatedAt,
  problems,
}: {
  /** When it last passed a check. */
  validatedAt: Date | null;
  /** What the last check found. */
  problems: readonly string[];
}): 'draft' | 'valid' | 'invalid' {
  if (problems.length > 0) return 'invalid';
  return validatedAt === null ? 'draft' : 'valid';
}
