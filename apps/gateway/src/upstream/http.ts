import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { checkPublicUrl, publicLookup } from '@yoke/config';
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import { ResponseTooLargeError } from './errors.ts';

const PUBLIC_ONLY = new Agent({ connect: { lookup: publicLookup } });
const ANYWHERE = new Agent();

export interface HttpTarget {
  url: string;
  headers: Record<string, string>;
}

/**
 * Streamable HTTP to a connector, with limits on where it connects and how much it reads. `onBroken`
 * is told when an answer stops in the middle: the SDK would only wait for its timeout.
 */
export function createHttpTransport(
  { url, headers }: HttpTarget,
  limits: { allowPrivate: boolean; maxResponseBytes: number },
  onBroken: (error: unknown) => void,
): StreamableHTTPClientTransport {
  const limitedFetch: FetchLike = async (input, init) => {
    const target = new URL(input);
    // The stream for messages outside of a call. Nothing here would use them.
    if (init?.method === 'GET') return new Response(null, { status: 405 });
    if (!limits.allowPrivate) checkPublicUrl(target);
    const response = await undiciFetch(target, {
      // The two sets of fetch types describe the same objects.
      ...(init as unknown as UndiciRequestInit),
      dispatcher: limits.allowPrivate ? ANYWHERE : PUBLIC_ONLY,
    });
    const body = response.body as ReadableStream<Uint8Array> | null;
    return new Response(body && limited(body, limits.maxResponseBytes, onBroken), {
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers],
    });
  };
  return new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers }, fetch: limitedFetch });
}

function limited(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  onBroken: (error: unknown) => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let size = 0;
  let cancelled = false;
  return new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        // The reader of this stream has what it needs, and the stream is closed.
        if (cancelled) return;
        if (done) {
          controller.close();
          return;
        }
        size += value.byteLength;
        if (size > maxBytes) throw new ResponseTooLargeError('response too large');
        controller.enqueue(value);
      } catch (error) {
        if (cancelled) return;
        controller.error(error);
        void reader.cancel(error).catch(() => undefined);
        onBroken(error);
      }
    },
    cancel(reason) {
      cancelled = true;
      return reader.cancel(reason);
    },
  });
}
