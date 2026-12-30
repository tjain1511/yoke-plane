import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import { AddressNotAllowedError, checkPublicUrl, publicLookup } from './addresses.ts';

const PUBLIC_ONLY = new Agent({ connect: { lookup: publicLookup } });
const ANYWHERE = new Agent();

export interface OutboundLimits {
  /** Lets requests go to http:// and to private addresses. */
  allowPrivate: boolean;
  /** For the whole exchange, the body included. A signal of the caller can end it earlier. */
  timeoutMs: number;
  maxResponseBytes: number;
  /** Gives the first bytes of an answer that is too long, for a caller that needs only those. */
  cut?: boolean;
}

/** Why there is no answer, in fixed words that can be shown to a user. */
export class OutboundError extends Error {
  override readonly name = 'OutboundError';
  readonly reason: 'address_not_allowed' | 'timeout' | 'too_large' | 'unreachable';
  constructor(reason: OutboundError['reason'], cause?: unknown) {
    super(MESSAGES[reason], { cause });
    this.reason = reason;
  }
}
const MESSAGES: Record<OutboundError['reason'], string> = {
  address_not_allowed: 'this installation does not allow its address',
  timeout: 'it did not answer in time',
  too_large: 'its answer is too long',
  unreachable: 'it cannot be reached',
};

export type OutboundFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * `fetch` for addresses that a tenant or another server chose. Private addresses are refused when the
 * connection is made, redirects are returned and never followed, and the body is read here, within the
 * limits. Rejects with an `OutboundError` only.
 */
export const createOutboundFetch =
  ({ allowPrivate, timeoutMs, maxResponseBytes, cut = false }: OutboundLimits): OutboundFetch =>
  async (input, init = {}) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    try {
      const url = new URL(input);
      if (!allowPrivate) checkPublicUrl(url);
      const response = await undiciFetch(url, {
        // The two sets of fetch types describe the same objects.
        ...(init as unknown as UndiciRequestInit),
        // undici knows its own FormData and Headers only; these are what callers use.
        ...(init.headers !== undefined && { headers: [...new Headers(init.headers)] }),
        ...(init.body instanceof URLSearchParams && { body: init.body.toString() }),
        redirect: 'manual',
        signal,
        dispatcher: allowPrivate ? ANYWHERE : PUBLIC_ONLY,
      });
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        // Leaving the loop cancels the rest.
        if (size > maxResponseBytes && !cut) throw new OutboundError('too_large');
        chunks.push(chunk);
        if (size >= maxResponseBytes && cut) break;
      }
      const { status, statusText } = response;
      const headers = [...response.headers] as [string, string][];
      const body = status === 204 || status === 205 || status === 304 ? null : Buffer.concat(chunks);
      return new Response(body, { status, statusText, headers });
    } catch (error) {
      throw toOutboundError(error, signal.aborted);
    }
  };

function toOutboundError(error: unknown, timedOut: boolean): OutboundError {
  if (error instanceof OutboundError) return error;
  for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof AddressNotAllowedError) return new OutboundError('address_not_allowed');
  }
  return new OutboundError(timedOut ? 'timeout' : 'unreachable', error);
}
