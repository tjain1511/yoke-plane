/**
 * The last measurements of something that happens often. Cheap enough for every frame of a terminal: a ring of
 * numbers, which is sorted only when somebody asks.
 */
export class Samples {
  readonly #values: number[] = [];
  readonly #size: number;
  #count = 0;

  constructor(size = 256) {
    this.#size = size;
  }

  add(value: number): void {
    this.#values[this.#count % this.#size] = value;
    this.#count += 1;
  }

  /** How many there were, also those that are forgotten. */
  get count(): number {
    return this.#count;
  }

  /** The value that this share of them does not exceed. Null without any. */
  at(share: number): number | null {
    const sorted = [...this.#values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? null;
  }

  /** For a log: the median, the 95th percentile and how many. Undefined without any. */
  get summary(): { p50: number; p95: number; count: number } | undefined {
    const [p50, p95] = [this.at(0.5), this.at(0.95)];
    if (p50 === null || p95 === null) return undefined;
    const rounded = (value: number) => Math.round(value * 100) / 100;
    return { p50: rounded(p50), p95: rounded(p95), count: this.#count };
  }
}
