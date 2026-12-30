import { createOutboundFetch, type OutboundFetch } from '@yoke/config/outbound';
import { SecretSourceCredential } from '@yoke/contracts';
import type { SecretSourceRecord } from '@yoke/db';
import type { Clock } from '@yoke/domain';
import { openSource, SourceError, type SecretSource, type SourceUse } from '@yoke/secrets/sources';
import type { ApiConfig } from './config.ts';

export type SourceReading =
  | { ok: true; values: Record<string, string>; expiresAt: Date | null }
  /** Follows the name of the source in a sentence, without its full stop. */
  | { ok: false; error: string };

/** For everything that one source needs, a login included. */
const READ_TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 1024 * 1024;
/** How long a reading may serve the same turn again. Another turn never gets it. */
const KEEP_MS = 10_000;
/** Linux takes no longer text for one variable. */
const MAX_VALUE_BYTES = 120_000;

/** Asks secret sources. Keeps a reading for a moment and for its own turn only, in memory. */
export class SourceReader {
  readonly #clock: Clock;
  readonly #fetch: OutboundFetch;
  readonly #stsEndpoint: string | undefined;
  readonly #kept = new Map<string, { reading: SourceReading; until: number }>();

  constructor({
    config,
    clock,
  }: {
    config: Pick<ApiConfig, 'YOKE_ALLOW_PRIVATE_SECRET_SOURCES' | 'YOKE_STS_ENDPOINT'>;
    clock: Clock;
  }) {
    this.#clock = clock;
    this.#stsEndpoint = config.YOKE_STS_ENDPOINT;
    this.#fetch = createOutboundFetch({
      allowPrivate: config.YOKE_ALLOW_PRIVATE_SECRET_SOURCES,
      timeoutMs: READ_TIMEOUT_MS,
      maxResponseBytes: MAX_ANSWER_BYTES,
    });
  }

  /** What the same turn read from this version of the source a moment ago. */
  recent(turnId: string, source: SecretSourceRecord): SourceReading | undefined {
    const kept = this.#kept.get(keyOf(turnId, source));
    return kept && this.#clock.now().getTime() < kept.until ? kept.reading : undefined;
  }

  /** Never rejects because of the source. `credential` is what the secret store holds for it. */
  async read(
    turnId: string,
    source: SecretSourceRecord,
    credential: string,
    use: SourceUse,
  ): Promise<SourceReading> {
    const reading = await this.#attempt(async () => {
      const { values, expiresAt } = await this.#open(source, credential, use).resolve();
      for (const [field, value] of Object.entries(values)) {
        // Starting a program would fail, with the value in the error.
        if (value.includes('\0')) throw new SourceError(`its field "${field}" is not text`);
        if (Buffer.byteLength(value) > MAX_VALUE_BYTES) {
          throw new SourceError(`its field "${field}" is too long for a variable`);
        }
      }
      if (expiresAt && expiresAt <= this.#clock.now()) throw new SourceError('its values have expired');
      return { ok: true, values, expiresAt };
    });
    this.#keep(keyOf(turnId, source), reading);
    return reading;
  }

  /** Why the source could not be read, or null. */
  async check(source: SecretSourceRecord, credential: string, use: SourceUse): Promise<string | null> {
    const reading = await this.#attempt(async () => {
      await this.#open(source, credential, use).check();
      return { ok: true, values: {}, expiresAt: null };
    });
    return reading.ok ? null : reading.error;
  }

  #open(source: SecretSourceRecord, credential: string, use: SourceUse): SecretSource {
    return openSource(source.config, SecretSourceCredential.parse(JSON.parse(credential)), use, {
      fetch: this.#fetch,
      now: () => this.#clock.now(),
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      stsEndpoint: this.#stsEndpoint,
    });
  }

  async #attempt(work: () => Promise<SourceReading>): Promise<SourceReading> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof SourceError) return { ok: false, error: error.message };
      throw error;
    }
  }

  #keep(key: string, reading: SourceReading): void {
    const end = reading.ok ? reading.expiresAt?.getTime() : undefined;
    const until = Math.min(this.#clock.now().getTime() + KEEP_MS, end ?? Infinity);
    const kept = { reading, until };
    this.#kept.set(key, kept);
    setTimeout(() => {
      if (this.#kept.get(key) === kept) this.#kept.delete(key);
    }, KEEP_MS).unref();
  }
}

const keyOf = (turnId: string, { id, version }: SecretSourceRecord): string =>
  `${turnId}:${id}:${String(version)}`;
