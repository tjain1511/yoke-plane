import { amazonRegion, REGIONS, roundTrip } from '@yoke/compute-adapters';
import type { ProviderRegion } from '@yoke/contracts';

/** Distances hardly change, and everybody who opens the form asks. */
const KEPT_MS = 10 * 60_000;

/**
 * How far the regions of the providers are from this platform, as measured from here. Each address gets a few
 * connections that carry nothing, and only after somebody asked. Without the internet every distance is null.
 */
export class ProviderRegions {
  readonly #measure: (host: string) => Promise<number | null>;
  readonly #known = new Map<string, { at: number; distance: Promise<number | null> }>();

  constructor(measure: (host: string) => Promise<number | null> = roundTrip) {
    this.#measure = measure;
  }

  /** The nearest first, then those of which nothing is known. `used`: regions of AWS that profiles have. */
  async list(used: readonly string[] = []): Promise<ProviderRegion[]> {
    const listed = new Set(REGIONS['aws-ec2'].map(({ region }) => region));
    const more = [...new Set(used)].filter((region) => !listed.has(region)).map(amazonRegion);
    const regions = (['aws-ec2', 'daytona', 'railway'] as const).flatMap((kind) =>
      [...REGIONS[kind], ...(kind === 'aws-ec2' ? more : [])].map((item) => ({ kind, ...item })),
    );
    const measured = await Promise.all(
      regions.map(async ({ near, ...region }) => ({ ...region, distanceMs: await this.#distance(near) })),
    );
    return measured.sort((a, b) => (a.distanceMs ?? Infinity) - (b.distanceMs ?? Infinity) || 0);
  }

  #distance(host: string): Promise<number | null> {
    const known = this.#known.get(host);
    if (known && performance.now() - known.at < KEPT_MS) return known.distance;
    const distance = this.#measure(host).then((ms) => {
      // Maybe the network was away for a moment.
      if (ms === null) this.#known.delete(host);
      return ms;
    });
    this.#known.set(host, { at: performance.now(), distance });
    return distance;
  }
}
