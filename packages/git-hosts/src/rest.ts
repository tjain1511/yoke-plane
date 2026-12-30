import { createOutboundFetch, type OutboundFetch } from '@yoke/config/outbound';
import type { z } from 'zod';
import { GitHostError, toGitHostError } from './errors.ts';

/** A page of 100 repositories is about 700 KB. */
const MAX_RESPONSE_BYTES = 5_000_000;

export interface RestRequest {
  method?: string;
  body?: unknown;
  signal: AbortSignal;
  /** Statuses that are an answer too. */
  also?: number[];
}

export interface Rest {
  outbound: OutboundFetch;
  /** One call of the API. Every status that is not a success and not in `also` is a `GitHostError`. */
  request: (path: string, authorization: string, options: RestRequest) => Promise<Response>;
  read: <Schema extends z.ZodType>(response: Response, schema: Schema) => Promise<z.output<Schema>>;
  /** Everything that goes wrong between this process and the host becomes a `GitHostError`. */
  guarded: <T>(work: () => Promise<T>) => Promise<T>;
}

/** The API of one host. Its messages name the host and never contain what it sent. */
export function createRest({
  name,
  apiUrl,
  allowPrivate,
  deadlineMs,
  headers,
}: {
  name: string;
  apiUrl: string;
  allowPrivate: boolean;
  deadlineMs: number;
  headers: Record<string, string>;
}): Rest {
  const outbound = createOutboundFetch({
    allowPrivate,
    timeoutMs: Math.min(deadlineMs, 10_000),
    maxResponseBytes: MAX_RESPONSE_BYTES,
  });
  return {
    outbound,
    request: async (path, authorization, { method = 'GET', body, signal, also = [] }) => {
      const response = await outbound(`${apiUrl}${path}`, {
        method,
        signal,
        headers: {
          ...headers,
          authorization,
          'user-agent': 'yoke',
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      const { status } = response;
      if ((status >= 200 && status < 300) || also.includes(status)) return response;
      if (status === 401) throw new GitHostError('token_refused', `${name} does not accept the token`);
      const limited =
        response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after');
      if (status === 429 || (status === 403 && limited)) {
        throw new GitHostError('rate_limited', `${name} asks to wait before the next request`);
      }
      // A redirect is a repository that has another name now.
      if ([301, 307, 403, 404, 451].includes(status)) {
        throw new GitHostError('no_access', `${name} does not show this to the account`);
      }
      throw new GitHostError(
        status >= 500 ? 'unreachable' : 'unexpected',
        `${name} answered with status ${String(status)}`,
      );
    },
    read: async (response, schema) => {
      const parsed = schema.safeParse(await response.json().catch(() => undefined));
      if (parsed.success) return parsed.data;
      throw new GitHostError('unexpected', `${name} sent an answer that cannot be used`);
    },
    guarded: async (work) => {
      try {
        return await work();
      } catch (error) {
        throw toGitHostError(error, name);
      }
    },
  };
}

export const bearer = (token: string): string => `Bearer ${token}`;

/** Undefined instead of what the account may not see. */
export async function ifVisible<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof GitHostError && error.problem === 'no_access') return undefined;
    throw error;
  }
}

/** The host said no to a pull request, which has reasons that people can do something about. */
export const pullRequestRefused = (name: string, what: string): GitHostError =>
  new GitHostError(
    'pull_request_refused',
    `${name} did not open the ${what}: maybe the branches do not differ, or the repository does not take one`,
  );
export const pullRequestNotAllowed = (name: string, what: string): GitHostError =>
  new GitHostError(
    'no_access',
    `${name} does not let the account open a ${what} here: maybe its token, or the App, lacks the permission for it`,
  );
