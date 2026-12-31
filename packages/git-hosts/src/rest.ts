import { createOutboundFetch, type OutboundFetch } from '@yoke/config/outbound';
import type { GitProblem } from '@yoke/contracts';
import type { z } from 'zod';
import { GitHostError, toGitHostError } from './errors.ts';
import type { GitHost, HostFileEntry, HostFiles, ReadFiles } from './host.ts';

/** A page of 100 repositories is about 700 KB. */
const MAX_RESPONSE_BYTES = 5_000_000;
const MAX_HOPS = 3;
/** A repository in one zip file. */
const MAX_ARCHIVE_BYTES = 48 * 1024 * 1024;
const ARCHIVE_TIMEOUT_MS = 60_000;

export interface RestRequest {
  method?: string;
  body?: unknown;
  signal: AbortSignal;
  /** Statuses that are an answer too. */
  also?: number[];
}

export interface Rest {
  outbound: OutboundFetch;
  /**
   * One call of the API. Follows a repository that has another name now, as git does. Every status that is
   * not a success and not in `also` is a `GitHostError`.
   */
  request: (path: string, authorization: string | null, options: RestRequest) => Promise<Response>;
  read: <Schema extends z.ZodType>(response: Response, schema: Schema) => Promise<z.output<Schema>>;
  /**
   * Reads a file of any size up to a limit. Hosts send the asker on to another address for those, where the
   * sign-in does not go.
   */
  download: (path: string, authorization: string | null) => Promise<Uint8Array>;
  /** Asks for a repository as git does before it clones or pushes. See `GitHost.gitAccess`. */
  gitAccess: GitHost['gitAccess'];
  /** Everything that goes wrong between this process and the host becomes a `GitHostError`. */
  guarded: <T>(work: () => Promise<T>) => Promise<T>;
}

/** The API of one host. Its messages name the host and never contain what it sent. */
export function createRest({
  name,
  webUrl,
  apiUrl,
  allowPrivate,
  deadlineMs,
  headers,
  explain = () => undefined,
}: {
  name: string;
  /** Where git clones from. */
  webUrl: string;
  apiUrl: string;
  allowPrivate: boolean;
  deadlineMs: number;
  headers: Record<string, string>;
  /** Why the host refuses with status 403 or 404, if it says so in the headers. */
  explain?: (response: Response) => GitHostError | undefined;
}): Rest {
  const outbound = createOutboundFetch({
    allowPrivate,
    timeoutMs: Math.min(deadlineMs, 10_000),
    maxResponseBytes: MAX_RESPONSE_BYTES,
  });
  // Every branch and tag of a large repository is in the answer. What counts is at its start.
  const outboundGit = createOutboundFetch({
    allowPrivate,
    timeoutMs: Math.min(deadlineMs, 10_000),
    maxResponseBytes: 256_000,
    cut: true,
  });
  const outboundFile = createOutboundFetch({
    allowPrivate,
    timeoutMs: ARCHIVE_TIMEOUT_MS,
    maxResponseBytes: MAX_ARCHIVE_BYTES,
  });
  /** Every status that is no answer as an error. */
  const refusal = (response: Response): GitHostError => {
    const { status } = response;
    if (status === 401) return new GitHostError('token_refused', `${name} does not accept the token`);
    const limited =
      response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after');
    if (status === 429 || (status === 403 && limited)) {
      return new GitHostError('rate_limited', `${name} asks to wait before the next request`);
    }
    if ([301, 302, 307, 308, 403, 404, 451].includes(status)) {
      return explain(response) ?? new GitHostError('no_access', `${name} does not show this to the account`);
    }
    return new GitHostError(
      status >= 500 ? 'unreachable' : 'unexpected',
      `${name} answered with status ${String(status)}`,
    );
  };
  return {
    outbound,
    download: async (path, authorization) => {
      let url = `${apiUrl}${path}`;
      for (let hops = 0; ; hops++) {
        const signIn = authorization !== null && url.startsWith(`${apiUrl}/`) ? { authorization } : {};
        const response = await outboundFile(url, { headers: { 'user-agent': 'yoke', ...signIn } });
        const location = response.headers.get('location');
        const isMoved = [301, 302, 307, 308].includes(response.status) && location !== null;
        if (response.status === 200) return new Uint8Array(await response.arrayBuffer());
        if (!isMoved || hops === MAX_HOPS || !URL.canParse(location, url)) throw refusal(response);
        url = new URL(location, url).href;
      }
    },
    gitAccess: async (fullName, credential, wants) => {
      const service = wants === 'write' ? 'git-receive-pack' : 'git-upload-pack';
      const addressOf = (repository: string) => `${webUrl}/${repository}.git/info/refs?service=${service}`;
      const headers: Record<string, string> = { 'user-agent': 'git/2.47.0' };
      if (credential) {
        const pair = `${credential.username}:${credential.password}`;
        headers['authorization'] = `Basic ${Buffer.from(pair).toString('base64')}`;
      }
      let current = fullName;
      let response = await outboundGit(addressOf(current), { headers });
      for (let hops = 0; hops < MAX_HOPS && [301, 302, 307, 308].includes(response.status); hops++) {
        // The sign-in is sent there too, so only to a repository of the same host.
        const next = movedTo(addressOf(current), response, webUrl)?.slice(webUrl.length + 1);
        const moved = /^([^?]+?)(?:\.git)?\/info\/refs(?:\?|$)/.exec(next ?? '')?.[1];
        if (moved === undefined) break;
        current = moved;
        response = await outboundGit(addressOf(current), { headers });
      }
      const { status } = response;
      if (status === 200) {
        const text = await response.text();
        const branch = /symref=HEAD:refs\/heads\/([^\s\0]+)/.exec(text)?.[1];
        const branches = [...text.matchAll(/ refs\/heads\/([^\s\0]+)[\n\0]/g)].map(([, name = '']) => name);
        return { fullName: current, defaultBranch: branch ?? null, branches };
      }
      if (status === 429) {
        throw new GitHostError('rate_limited', `${name} asks to wait before the next request`);
      }
      if (status >= 500) {
        throw new GitHostError('unreachable', `${name} answered with status ${String(status)}`);
      }
      // Hosts refuse with 401, 403 or 404, and do not say which reason it has.
      return undefined;
    },
    request: async (path, authorization, { method = 'GET', body, signal, also = [] }) => {
      let url = `${apiUrl}${path}`;
      let response: Response;
      for (let hops = 0; ; hops++) {
        response = await outbound(url, {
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
        // 301 and 302 would make a GET of anything else.
        const moved =
          [307, 308].includes(response.status) || (method === 'GET' && [301, 302].includes(response.status));
        const next = moved ? movedTo(url, response, apiUrl) : undefined;
        if (next === undefined || hops === MAX_HOPS) break;
        url = next;
      }
      const { status } = response;
      if ((status >= 200 && status < 300) || also.includes(status)) return response;
      throw refusal(response);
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

/** Where a redirect goes, if that is still the API: the token is sent there too. */
function movedTo(from: string, response: Response, apiUrl: string): string | undefined {
  const location = response.headers.get('location');
  if (location === null || !URL.canParse(location, from)) return undefined;
  const { href } = new URL(location, from);
  return href.startsWith(`${apiUrl}/`) ? href : undefined;
}

export const bearer = (token: string): string => `Bearer ${token}`;

/** Undefined instead of what the account may not see, for whatever reason that is. */
export async function ifVisible<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof GitHostError && HIDDEN.has(error.problem)) return undefined;
    throw error;
  }
}

const HIDDEN: ReadonlySet<GitProblem> = new Set(['no_access', 'permission_missing', 'sso_required']);

/** The host said no to a pull request, which has reasons that people can do something about. */
export const pullRequestRefused = (name: string, what: string): GitHostError =>
  new GitHostError(
    'pull_request_refused',
    `${name} did not open the ${what}: maybe the branches do not differ, or the repository does not take one`,
  );
/** The branch is at the host already, so the account reaches the repository. */
export const pullRequestNotAllowed = (name: string, what: string, permission: string): GitHostError =>
  new GitHostError(
    'permission_missing',
    `${name} does not let the account open a ${what} here: its token needs the permission ${permission}`,
    [permission],
  );
