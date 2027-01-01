import type { ResourceRef, UnavailableResource } from '@yoke/contracts';

/** What a turn starts with and without. */
export interface Availability {
  missing: UnavailableResource[];
  /** What it was tried for and got. */
  working: ResourceRef[];
  /** Nobody can say yet, for example while a machine is joining a network. */
  unknown?: Pick<ResourceRef, 'kind' | 'id'>[];
}

export interface AvailabilityChange {
  /** Missing since now, or for another reason than before. */
  lost: UnavailableResource[];
  /** Was missing until now. */
  regained: ResourceRef[];
  /** Was missing, and the session does not have it any more. */
  forgotten: ResourceRef[];
}

const keyOf = ({ kind, id }: Pick<ResourceRef, 'kind' | 'id'>) => `${kind}:${id}`;

/**
 * What to say about a turn, given what the turn before went without. What stays as it was is not in it:
 * people are told once, not for every turn.
 */
export function availabilityChange(
  before: readonly UnavailableResource[],
  { missing, working, unknown = [] }: Availability,
): AvailabilityChange {
  const known = new Map(before.map((one) => [keyOf(one), one]));
  const now = new Set(missing.map(keyOf));
  const works = new Map(working.map((one) => [keyOf(one), one]));
  const open = new Set(unknown.map(keyOf));
  const over = before.filter((one) => !now.has(keyOf(one)) && !open.has(keyOf(one)));
  return {
    lost: missing.filter((one) => known.get(keyOf(one))?.code !== one.code),
    regained: over.flatMap((one) => works.get(keyOf(one)) ?? []),
    forgotten: over.filter((one) => !works.has(keyOf(one))),
  };
}
