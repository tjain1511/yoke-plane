import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { ComputeRejectedError, ComputeTimeoutError } from '../errors.ts';

export interface DaytonaClientOptions {
  baseUrl: string;
  apiKey: string;
  /** For one attempt of an ordinary call. */
  timeoutMs: number;
  /** Before the second attempt. Doubles for each further one. */
  retryDelayMs: number;
}

export interface CallOptions {
  body?: unknown;
  form?: () => FormData;
  headers?: Record<string, string>;
  /** Repeating the call is harmless, so it is repeated when its outcome is unknown. */
  idempotent?: boolean;
  /** Statuses the caller handles itself. Any other failure throws. */
  expect?: readonly number[];
  /** Limits `expect` to answers whose message matches. */
  expectMessage?: RegExp;
  timeoutMs?: number;
}

export interface Answer {
  status: number;
  json: unknown;
}

const MAX_ATTEMPTS = 4;
const MAX_RETRY_AFTER_MS = 10_000;

const ErrorBody = z.object({ code: z.string().optional(), message: z.string().optional() });

/**
 * Calls the Daytona API. Throws `ComputeTimeoutError` when it is not known whether a call took effect
 * or when Daytona is busy, and `ComputeRejectedError` when Daytona refused it.
 */
export class DaytonaClient {
  readonly #options: DaytonaClientOptions;

  constructor(options: DaytonaClientOptions) {
    this.#options = options;
  }

  /** `path` is relative to the API, or a full URL that Daytona gave us. */
  async call(method: string, path: string, options: CallOptions = {}): Promise<Answer> {
    const { retryDelayMs } = this.#options;
    const url = this.#url(path);
    const what = `Daytona ${method} ${url.pathname}`;
    for (let attempt = 1; ; attempt++) {
      const last = attempt >= MAX_ATTEMPTS;
      let delayMs = retryDelayMs * 2 ** (attempt - 1);
      let response: Response;
      let text: string;
      try {
        response = await this.#fetch(method, url, options);
        text = await response.text();
      } catch (error) {
        if (options.idempotent && !last) {
          await sleep(delayMs);
          continue;
        }
        throw new ComputeTimeoutError(`${what} did not answer: ${reasonOf(error)}`);
      }
      const json = parse(text);
      const described = this.#describe(json);
      const expected =
        options.expect?.includes(response.status) && (options.expectMessage?.test(described) ?? true);
      if (response.ok || expected) return { status: response.status, json };

      const problem = this.#clean(`${what} answered ${String(response.status)}${described}`);
      const busy = response.status === 429;
      if (!busy && response.status < 500 && response.status !== 408) throw new ComputeRejectedError(problem);
      // A request that was turned away for load had no effect, so any call may be repeated then.
      if (last || !(busy || options.idempotent)) throw new ComputeTimeoutError(problem);
      const retryAfterMs = Number(response.headers.get('retry-after')) * 1000;
      if (retryAfterMs > 0) delayMs = Math.min(retryAfterMs, MAX_RETRY_AFTER_MS);
      await sleep(delayMs);
    }
  }

  #url(path: string): URL {
    const { baseUrl } = this.#options;
    if (path.startsWith('/')) return new URL(baseUrl.replace(/\/$/, '') + path);
    const url = new URL(path);
    // The key goes with every call, so it must not travel in the clear.
    if (url.protocol !== 'https:' && new URL(baseUrl).protocol === 'https:') {
      throw new ComputeRejectedError(`Daytona named an address without TLS: ${url.host}`);
    }
    return url;
  }

  #fetch(method: string, url: URL, { body, form, headers, timeoutMs }: CallOptions): Promise<Response> {
    return fetch(url, {
      method,
      headers: {
        ...headers,
        authorization: `Bearer ${this.#options.apiKey}`,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      ...(form && { body: form() }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs ?? this.#options.timeoutMs),
    });
  }

  #describe(json: unknown): string {
    const { data } = ErrorBody.safeParse(json);
    // Cleaned before it is cut: a part of the key would not be found.
    const message = data?.message === undefined ? undefined : this.#clean(data.message).slice(0, 500);
    const parts = [data?.code, message].filter((part) => part !== undefined);
    return parts.length > 0 ? ` (${parts.join(': ')})` : '';
  }

  /** In case Daytona ever repeats the key in a message. */
  #clean(message: string): string {
    return message.replaceAll(this.#options.apiKey, '[redacted]');
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** `fetch` hides the reason in `cause`. Only its code is used: a message may hold anything. */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  if (error.name === 'TimeoutError') return 'timed out';
  const cause = error.cause as { code?: unknown } | undefined;
  return typeof cause?.code === 'string' ? cause.code : error.name;
}
