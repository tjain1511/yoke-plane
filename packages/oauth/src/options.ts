import { createOutboundFetch } from '@yoke/config/outbound';
import type { OAuthOptions } from './discovery.ts';

/** Metadata and tokens are small. */
const MAX_RESPONSE_BYTES = 256 * 1024;

/** Everything done with one of these has to end within `deadlineMs`, however many requests it takes. */
export function oauthOptions({
  allowPrivate,
  deadlineMs,
}: {
  /** Lets connectors have http:// and private addresses. */
  allowPrivate: boolean;
  deadlineMs: number;
}): OAuthOptions {
  const fetch = createOutboundFetch({
    allowPrivate,
    timeoutMs: Math.min(deadlineMs, 10_000),
    maxResponseBytes: MAX_RESPONSE_BYTES,
  });
  const signal = AbortSignal.timeout(deadlineMs);
  return { allowInsecure: allowPrivate, fetch: (url, init) => fetch(url, { ...init, signal }) };
}
