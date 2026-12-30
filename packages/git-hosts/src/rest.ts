import { createOutboundFetch, type OutboundFetch } from '@yoke/config/outbound';
import type { z } from 'zod';
import { GitHostError, toGitHostError } from './errors.ts';
import type { HostFileEntry, HostFiles, ReadFiles } from './host.ts';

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
  request: (path: string, authorization: string | null, options: RestRequest) => Promise<Response>;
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
          ...(authorization !== null && { authorization }),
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

/** Files that are read at once. */
const FILES_AT_ONCE = 6;

/** Reads what `choose` picked, a few at a time, and stops when it is more than was allowed. */
export async function readChosen<Entry extends HostFileEntry>(
  name: string,
  entries: readonly Entry[],
  { choose, maxBytes }: Pick<ReadFiles, 'choose' | 'maxBytes'>,
  load: (entry: Entry) => Promise<Uint8Array>,
): Promise<HostFiles['files']> {
  const picked = new Set(choose(entries));
  const chosen = entries.filter((entry) => picked.has(entry));
  const files: HostFiles['files'] = [];
  let left = maxBytes;
  const take = (bytes: number) => {
    left -= bytes;
    if (left < 0) throw new GitHostError('unexpected', `the files at ${name} are too large`);
  };
  // Refused before anything is read, where the host says how large they are.
  for (const { bytes } of chosen) take(bytes ?? 0);
  for (let at = 0; at < chosen.length; at += FILES_AT_ONCE) {
    const group = chosen.slice(at, at + FILES_AT_ONCE);
    const contents = await Promise.all(group.map(load));
    for (const [index, { path, executable, bytes }] of group.entries()) {
      const content = contents[index] ?? new Uint8Array();
      if (bytes === null) take(content.length);
      files.push({ path, executable, bytes: content.length, content });
    }
  }
  return files;
}

export const noSuchFolder = (name: string): GitHostError =>
  new GitHostError(
    'no_access',
    `${name} shows no such repository, branch, tag, commit or folder, or the account may not read it`,
  );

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
