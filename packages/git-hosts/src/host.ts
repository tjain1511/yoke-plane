import type { GitBranch, GitHostKind, GitRepository, PullRequest } from '@yoke/contracts';
import type { OAuthGrant } from '@yoke/oauth';

/** The App with which people connect. */
export interface GitHostApp {
  slug: string;
  clientId: string;
  clientSecret: string;
}

/** Who a token belongs to. */
export interface GitHostUser {
  /** Stays the same when they change their login. */
  id: string;
  login: string;
  displayName: string | null;
  /** When the token ends, if the host says so. */
  tokenExpiresAt: Date | null;
}

/** What git sends to the host. */
export interface GitCredential {
  username: string;
  password: string;
  expiresAt: Date | null;
}

/** A pull request as the host has it now. Hosts call it differently. */
export type HostPullRequest = Omit<PullRequest, 'refreshedAt'>;
export interface NewPullRequest {
  /** The branch with the work, which is at the host already. */
  head: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
}

/** A file of a commit, before it is read. */
export interface HostFileEntry {
  /** From the folder that was asked for. */
  path: string;
  executable: boolean;
  /** Null when the host does not say. */
  bytes: number | null;
}
export interface ReadFiles {
  /** A branch, a tag or a commit. Null: the default branch. */
  ref: string | null;
  /** Empty for the whole repository. */
  path: string;
  choose: (entries: readonly HostFileEntry[]) => readonly HostFileEntry[];
  /** Of all chosen files together. More is refused. */
  maxBytes: number;
}
export interface HostFiles {
  commit: string;
  files: (HostFileEntry & { content: Uint8Array })[];
  /** There is more in the folder than the host or this platform lists. */
  truncated: boolean;
}

/**
 * One kind of git host. Everything that differs between hosts is behind this: the rest of the platform
 * stores tokens, checks who may have them and gives them to machines in the same way for all.
 * Methods that talk to the host reject with a `GitHostError`, and give up after a while.
 */
export interface GitHost {
  readonly kind: GitHostKind;
  readonly name: string;
  readonly webUrl: string;
  /** "pull request", or what else the host calls it. */
  readonly pullRequestName: string;
  /** Whether people can connect with an App. Where they cannot, the methods for it reject. */
  readonly takesApp: boolean;
  /** Where people make a token of their own. */
  readonly newTokenUrl: string;
  /** Where people choose the repositories that the App may reach. */
  installUrl: (slug: string) => string;

  /** Whether this can be the name of a repository here. */
  isRepositoryName: (fullName: string) => boolean;
  /** The name of the repository at an address that somebody typed. Undefined for any other address. */
  parseUrl: (url: string) => string | undefined;
  pageUrl: (fullName: string) => string;
  cloneUrl: (fullName: string) => string;
  /** Whether git means this host. `host` has the port, if it is not the usual one. */
  isAt: (protocol: string, host: string) => boolean;
  /** Whom commits are attributed to, without telling the person's own address. */
  author: (user: Pick<GitHostUser, 'id' | 'login' | 'displayName'>) => { name: string; email: string };

  /** Where to send the browser of somebody who connects. */
  authorizationUrl: (
    app: GitHostApp,
    input: { redirectUri: string; state: string; verifier: string },
  ) => string;
  redeem: (
    app: GitHostApp,
    input: { callback: URLSearchParams; redirectUri: string; state: string; verifier: string; now: Date },
  ) => Promise<OAuthGrant>;
  refresh: (app: GitHostApp, grant: OAuthGrant, now: Date) => Promise<OAuthGrant>;
  /** Ends everything that the person authorized the App for. Succeeds when that is over already. */
  endGrant: (app: GitHostApp, accessToken: string) => Promise<void>;

  /** Whether a pasted text is a kind of token that this platform takes. */
  isPersonalToken: (token: string) => boolean;
  viewer: (token: string) => Promise<GitHostUser>;
  /** What the token reaches, up to a limit. `app`: only where the App is installed. */
  listRepositories: (
    token: string,
    auth: 'app' | 'token',
  ) => Promise<{ items: GitRepository[]; truncated: boolean }>;
  /** Undefined when it does not exist or the token may not read it. */
  getRepository: (token: string, fullName: string) => Promise<GitRepository | undefined>;
  listBranches: (
    token: string,
    fullName: string,
    query: { startsWith?: string | undefined; page: number; limit: number },
  ) => Promise<{ items: GitBranch[]; hasMore: boolean }>;

  /**
   * Reads files of one commit: those that `choose` picks of everything below `path`. Without a token only
   * what everybody can read. Rejects with `no_access` when there is no such commit or folder.
   */
  readFiles: (token: string | null, fullName: string, input: ReadFiles) => Promise<HostFiles>;

  /**
   * Opens a pull request. When there is an open one for the same branches, that one is returned, so it is
   * safe to repeat.
   */
  openPullRequest: (
    token: string,
    fullName: string,
    input: NewPullRequest,
  ) => Promise<{ pullRequest: HostPullRequest; created: boolean }>;
  getPullRequest: (token: string, fullName: string, number: number) => Promise<HostPullRequest>;

  /** A credential for one repository only, made from a token of the App. */
  scopedCredential: (app: GitHostApp, accessToken: string, fullName: string) => Promise<GitCredential>;
  /** The token as it is, for one that the person limited themselves. */
  credential: (token: string, expiresAt: Date | null) => GitCredential;
}
