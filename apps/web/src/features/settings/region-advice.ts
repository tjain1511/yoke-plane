import type { ComputeKind, ProviderRegion } from '@yoke/contracts';

/** From here on people notice it in every terminal and desktop: it is on top of their own way to the platform. */
const FAR_MS = 100;

const about = (ms: number): string => `about ${String(Math.max(1, Math.round(ms)))} ms`;

/** What to know about the region of a profile. Null when nothing is known, or nothing matters. */
export interface RegionAdvice {
  text: string;
  /** Another region would be clearly better. */
  isWarning: boolean;
}

/** The region with the shortest way to the platform. Only one that was measured. */
export const nearestRegion = (
  regions: readonly ProviderRegion[] | undefined,
  kind: ComputeKind,
): (ProviderRegion & { distanceMs: number }) | undefined =>
  regions
    ?.filter(
      (item): item is ProviderRegion & { distanceMs: number } =>
        item.kind === kind && item.distanceMs !== null,
    )
    .reduce<(ProviderRegion & { distanceMs: number }) | undefined>(
      (best, item) => (best && best.distanceMs <= item.distanceMs ? best : item),
      undefined,
    );

/** `region` as the profile has it. Empty when the provider chooses. */
export function regionAdvice(
  regions: readonly ProviderRegion[] | undefined,
  kind: ComputeKind,
  region: string,
): RegionAdvice | null {
  const nearest = nearestRegion(regions, kind);
  if (!nearest) return null;
  const place = nearest.place === nearest.region ? '' : ` (${nearest.place})`;
  const better = `The nearest is ${nearest.region}${place}, ${about(nearest.distanceMs)}.`;
  const chosen = regions?.find((item) => item.kind === kind && item.region === region.trim());
  if (!chosen) {
    return region.trim() === ''
      ? { text: `The provider chooses where machines run, which may be far away. ${better}`, isWarning: true }
      : { text: `How far away this region is was not measured. ${better}`, isWarning: false };
  }
  if (chosen.distanceMs === null) return null;
  const distance = `${chosen.place} is ${about(chosen.distanceMs)} away from the platform`;
  if (chosen.region === nearest.region)
    return { text: `${distance}. No other region is nearer.`, isWarning: false };
  if (chosen.distanceMs < FAR_MS) return { text: `${distance}.`, isWarning: false };
  return { text: `${distance}, which delays every key and click. ${better}`, isWarning: true };
}
