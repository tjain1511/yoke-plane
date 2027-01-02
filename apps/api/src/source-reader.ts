import { createOutboundFetch, type OutboundFetch } from '@yoke/config/outbound';
import { SecretSourceCredential, type UnavailableCode } from '@yoke/contracts';
import type { SecretSourceRecord } from '@yoke/db';
import type { Clock } from '@yoke/domain';
import type { IdentityIssuer } from '@yoke/secrets';
import {
  endCredentials,
  openSource,
  type SecretSource,
  SourceError,
  type SourceUse,
  type SourceValues,
} from '@yoke/secrets/sources';
import type { AwsSignIns } from './aws-sign-ins.ts';
import type { ApiConfig } from './config.ts';

export type SourceReading =
  | ({ ok: true } & SourceValues)
  /** Follows the name of the source in a sentence, without its full stop. */
  | { ok: false; error: string; code: UnavailableCode };

/** What one turn or one machine wants of one source. */
export interface SourceRequest {
  source: SecretSourceRecord;
  /** The ID of the turn or the machine. */
  holder: string;
  fields: ReadonlySet<string>;
  /** The longest that what is made for it may work. */
  maxSeconds: number;
}

/** For everything that one source needs, a login included. */
const READ_TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 1024 * 1024;
/** How long a reading may serve the same turn or machine again. Another one never gets it. */
const KEEP_MS = 10_000;
/** Linux takes no longer text for one variable. */
const MAX_VALUE_BYTES = 120_000;

/** Asks secret sources. Keeps a reading for a moment and for its own turn or machine only, in memory. */
export class SourceReader {
  readonly #clock: Clock;
  readonly #fetch: OutboundFetch;
  readonly #stsEndpoint: string | undefined;
  readonly #identity: IdentityIssuer;
  readonly #awsSignIns: AwsSignIns;
  readonly #kept = new Map<string, { reading: SourceReading; until: number }>();

  constructor({
    config,
    clock,
    identity,
    awsSignIns,
  }: {
    config: Pick<ApiConfig, 'YOKE_ALLOW_PRIVATE_SECRET_SOURCES' | 'YOKE_STS_ENDPOINT'>;
    clock: Clock;
    identity: IdentityIssuer;
    awsSignIns: AwsSignIns;
  }) {
    this.#clock = clock;
    this.#identity = identity;
    this.#awsSignIns = awsSignIns;
    this.#stsEndpoint = config.YOKE_STS_ENDPOINT;
    this.#fetch = createOutboundFetch({
      allowPrivate: config.YOKE_ALLOW_PRIVATE_SECRET_SOURCES,
      timeoutMs: READ_TIMEOUT_MS,
      maxResponseBytes: MAX_ANSWER_BYTES,
    });
  }

  /** What the same turn read from this version of the source a moment ago. */
  recent(request: SourceRequest): SourceReading | undefined {
    const kept = this.#kept.get(keyOf(request));
    return kept && this.#clock.now().getTime() < kept.until ? kept.reading : undefined;
  }

  /** Never rejects because of the source. `credential` is what the secret store holds for it, if anything. */
  async read(request: SourceRequest, credential: string | null, use: SourceUse): Promise<SourceReading> {
    const { source, fields, maxSeconds } = request;
    const reading = await this.#attempt(async () => {
      const found = await this.#open(source, credential, use, maxSeconds).resolve(fields);
      for (const [field, value] of Object.entries(found.values)) {
        // Starting a program would fail, with the value in the error.
        if (value.includes('\0')) throw new SourceError(`its field "${field}" is not text`);
        if (Buffer.byteLength(value) > MAX_VALUE_BYTES) {
          throw new SourceError(`its field "${field}" is too long for a variable`);
        }
      }
      if (found.expiresAt && found.expiresAt <= this.#clock.now()) {
        throw new SourceError('its values have expired');
      }
      return { ok: true, ...found };
    });
    this.#keep(keyOf(request), reading);
    return reading;
  }

  /** Why the source could not be read, or null. */
  async check(
    source: SecretSourceRecord,
    credential: string | null,
    use: SourceUse,
    maxSeconds: number,
  ): Promise<string | null> {
    const reading = await this.#attempt(async () => {
      await this.#open(source, credential, use, maxSeconds).check();
      return { ok: true, values: {}, expiresAt: null };
    });
    return reading.ok ? null : reading.error;
  }

  /** Ends what a reading gave out. Rejects with a `SourceError` when nobody answered. */
  end(endings: Parameters<typeof endCredentials>[0]): Promise<boolean> {
    return endCredentials(endings, { fetch: this.#fetch, signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
  }

  #open(
    source: SecretSourceRecord,
    credential: string | null,
    use: SourceUse,
    maxSeconds: number,
  ): SecretSource {
    if (source.config.kind === 'aws_sso') return this.#awsSignIns.open(source.config, use, maxSeconds);
    const parsed = credential === null ? undefined : SecretSourceCredential.parse(JSON.parse(credential));
    return openSource(source.config, parsed, use, {
      fetch: this.#fetch,
      now: () => this.#clock.now(),
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      stsEndpoint: this.#stsEndpoint,
      identity: this.#identity,
      maxSeconds,
    });
  }

  async #attempt(work: () => Promise<SourceReading>): Promise<SourceReading> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof SourceError) {
        return { ok: false, error: error.message, code: error.code };
      }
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

const keyOf = ({ holder, source: { id, version }, fields, maxSeconds }: SourceRequest): string =>
  JSON.stringify([holder, id, version, maxSeconds, [...fields].sort()]);
