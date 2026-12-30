import { z } from 'zod';
import { Id, PageQuery, Timestamp, UserRef } from './common.ts';

/** Where repositories are. Each kind has one implementation in `packages/git-hosts`. */
export const GitHostKind = z.enum(['github', 'gitlab']);
export type GitHostKind = z.infer<typeof GitHostKind>;

/** Tells whether something is at this host. */
export const isAtGitHost = (item: { host: string }, host: string) => item.host === host;

/** `owner/name`, or longer on hosts with groups inside groups. Each host checks its own form. */
export const GitRepositoryName = z
  .string()
  .max(300)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)+$/, { error: 'must be like owner/name' })
  .refine((name) => !name.split('/').some((part) => part === '.' || part === '..'), {
    error: 'must be like owner/name',
  });
export type GitRepositoryName = z.infer<typeof GitRepositoryName>;

/** A branch, a tag or a commit. What git itself refuses as a name is refused here. */
export const GitRef = z
  .string()
  .min(1)
  .max(255)
  .regex(/^(?![-/.])[^\s~^:?*[\\\p{Cc}]+(?<![/.])$/u, { error: 'not a name that git accepts' })
  .refine((ref) => !/\.\.|@\{|\/\/|\/\.|\.lock(?:\/|$)/.test(ref) && ref !== '@', {
    error: 'not a name that git accepts',
  });
export type GitRef = z.infer<typeof GitRef>;

export const GitCommit = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/);

/**
 * The repository a session works in. With `fullName` it is cloned with a git account of the person,
 * with `url` as anybody could: only public repositories.
 */
export const SessionRepositoryInput = z
  .strictObject({
    host: GitHostKind.default('github'),
    fullName: GitRepositoryName.optional(),
    /** For example `https://github.com/owner/name`. Never with a user name or a token in it. */
    url: z
      .url({ protocol: /^https?$/, error: 'must be an https address' })
      .max(2_000)
      .optional(),
    /** One of the person's own. When left out: the one that they connected last. */
    accountId: Id.optional(),
    /** When left out: the default branch. */
    ref: GitRef.optional(),
  })
  .refine(({ fullName, url }) => (fullName === undefined) !== (url === undefined), {
    path: ['fullName'],
    error: 'name the repository with either `fullName` or `url`',
  })
  .refine(({ url, accountId }) => url === undefined || accountId === undefined, {
    path: ['accountId'],
    error: 'an address is cloned without an account; use `fullName` instead',
  });
export type SessionRepositoryInput = z.infer<typeof SessionRepositoryInput>;

/** A session with more than this is better split. Each is cloned one after the other. */
export const MAX_SESSION_REPOSITORIES = 10;

/** All repositories of a session, the first of which is where its agent starts. */
export const SessionRepositoryInputs = z.array(SessionRepositoryInput).max(MAX_SESSION_REPOSITORIES);

/**
 * What git on a session's machine may sign in to: the repositories of the session, or everything that the
 * git account of its owner reaches.
 */
export const RepositoryAccess = z.enum(['selected', 'account']);
export type RepositoryAccess = z.infer<typeof RepositoryAccess>;

/** Why a repository could not be cloned. */
export const GitCloneProblem = z.enum([
  /** It does not exist, or the account may not read it. Hosts do not say which. */
  'no_access',
  /** The branch, tag or commit does not exist. */
  'ref_not_found',
  /** The account was disconnected, or has to be connected again. */
  'account_unavailable',
  /** A setting does not allow this host, owner or way to clone. */
  'not_allowed',
  'unreachable',
  /** The machine has no git. */
  'git_missing',
  'failed',
]);
export type GitCloneProblem = z.infer<typeof GitCloneProblem>;

/** How a pull request stands. A merge request of GitLab is one too. */
export const PullRequestState = z.enum(['open', 'merged', 'closed']);
export type PullRequestState = z.infer<typeof PullRequestState>;

export const PullRequest = z.object({
  number: z.number().int().positive(),
  url: z.string(),
  title: z.string(),
  state: PullRequestState,
  draft: z.boolean(),
  /** What automatic checks say about its last commit. Null: there are none, or the account may not see. */
  checks: z.enum(['pending', 'passing', 'failing']).nullable(),
  /** The branches at the host. */
  head: z.string(),
  base: z.string(),
  /** When the host was asked last. */
  refreshedAt: Timestamp,
});
export type PullRequest = z.infer<typeof PullRequest>;

export const SessionRepository = z.object({
  /** Tells the repositories of a session apart. Missing in older events. */
  id: Id.optional(),
  host: GitHostKind,
  fullName: z.string(),
  /** Its page at the host. */
  url: z.string(),
  /** Null: cloned without an account, or the account is gone. */
  accountId: Id.nullable(),
  /** What was asked for. Null: the default branch. */
  requestedRef: z.string().nullable(),
  /** The branch that is checked out, as of the last turn. Null before the clone, and on no branch. */
  branch: z.string().nullable(),
  commit: z.string().nullable(),
  /** The name of its directory on the machine. Null before the clone. Missing in older events. */
  directory: z.string().nullable().optional(),
  /** `pending`: cloned with the first turn, or again with the next one after a failure. */
  status: z.enum(['pending', 'cloning', 'ready', 'failed']),
  problem: GitCloneProblem.nullable(),
  /**
   * What the work is compared with, and where a pull request goes. Null before the clone, and in an empty
   * repository. Missing in older events, like the next two.
   */
  baseBranch: z.string().nullable().optional(),
  /** The branch that the platform makes for the session. Null: it works on what was checked out. */
  workBranch: z.string().nullable().optional(),
  pullRequest: PullRequest.nullable().optional(),
});
export type SessionRepository = z.infer<typeof SessionRepository>;

/** A path in a repository, as git names it. */
const FilePath = z.string().min(1).max(4_096);
const Count = z.number().int().nonnegative();

/** One file that differs from where the base branch was left. */
export const ChangedFile = z.object({
  path: FilePath,
  /** A renamed file is one that was deleted and one that was added. */
  change: z.enum(['added', 'modified', 'deleted']),
  /** Lines. Zero for a binary file. */
  additions: Count,
  deletions: Count,
  binary: z.boolean(),
  /** How far its last change got. */
  state: z.enum(['uncommitted', 'committed', 'pushed']),
});
export type ChangedFile = z.infer<typeof ChangedFile>;

export const RepositoryCommit = z.object({ commit: GitCommit, subject: z.string().max(200) });
export type RepositoryCommit = z.infer<typeof RepositoryCommit>;

/** More files or commits than this are only counted. */
export const MAX_REPORTED_FILES = 300;
export const MAX_REPORTED_COMMITS = 50;

/** The counts of a report, which is all that an event about it says. */
export const RepositoryChangeCounts = z.object({
  files: Count,
  additions: Count,
  deletions: Count,
  /** Files with changes that no commit has. */
  uncommitted: Count,
  /** Commits that the base branch does not have. */
  ahead: Count,
  /** Commits of the base branch that are missing here, as of the last time git asked the host. */
  behind: Count,
  /** Commits that the host does not have. */
  unpushed: Count,
});
export type RepositoryChangeCounts = z.infer<typeof RepositoryChangeCounts>;

/** What a session did to its repository, compared with its base branch. */
export const RepositoryChanges = z.object({
  /** Null while no branch is checked out. */
  branch: z.string().max(255).nullable(),
  commit: GitCommit.nullable(),
  base: z.string().max(255).nullable(),
  /** Whether the branch is at the host. */
  published: z.boolean(),
  counts: RepositoryChangeCounts,
  /** By path, up to `MAX_REPORTED_FILES`. */
  files: z.array(ChangedFile).max(MAX_REPORTED_FILES),
  /** Those that the base branch does not have, the newest first. */
  commits: z.array(RepositoryCommit).max(MAX_REPORTED_COMMITS),
});
export type RepositoryChanges = z.infer<typeof RepositoryChanges>;

/** The changes of one file since the base branch, as `git diff` prints them. */
export const FileDiff = z.object({
  path: FilePath,
  binary: z.boolean(),
  /** Empty for a binary file. */
  text: z.string(),
  /** It is longer than what is shown. */
  truncated: z.boolean(),
});
export type FileDiff = z.infer<typeof FileDiff>;

/** Why the machine did not do what somebody asked of its repository. */
export const RepositoryProblem = z.enum([
  ...GitCloneProblem.options,
  /** A turn is running. */
  'busy',
  /** The repository is not on the machine yet, or not any more. */
  'not_cloned',
  /** The base branch, or no branch, is checked out. Nothing is committed or pushed there. */
  'no_work_branch',
  'nothing_to_commit',
  'nothing_to_push',
  /** Nobody to attribute the commit to. */
  'no_author',
  /** The host has commits on this branch that the machine does not have, or protects it. */
  'push_rejected',
  /** A hook of the repository refused. */
  'hook_refused',
  /** The file has no changes any more. */
  'file_unchanged',
  /** The machine did not answer. What was asked for may have happened. */
  'timed_out',
]);
export type RepositoryProblem = z.infer<typeof RepositoryProblem>;

export const CommitMessage = z
  .string()
  .trim()
  .min(1)
  .max(5_000)
  .regex(/^[^\0]*$/);

/** What somebody can ask of the repository on the machine. */
export const RepositoryAction = z.discriminatedUnion('kind', [
  /** Looks again, after asking the host what is new there. */
  z.strictObject({ kind: z.literal('refresh') }),
  z.strictObject({ kind: z.literal('diff'), path: FilePath }),
  /** Everything that differs from the last commit, new files included. */
  z.strictObject({ kind: z.literal('commit'), message: CommitMessage }),
  /** Never replaces what is at the host. */
  z.strictObject({ kind: z.literal('push') }),
  /** For one that is not on the machine yet, for example because the last try failed. */
  z.strictObject({ kind: z.literal('clone') }),
]);
export type RepositoryAction = z.infer<typeof RepositoryAction>;

/** What a machine is asked to do: also `forget`, which follows from removing a repository. */
export const RepositoryTask = z.discriminatedUnion('kind', [
  ...RepositoryAction.options,
  z.strictObject({ kind: z.literal('forget'), deleteFiles: z.boolean() }),
]);
export type RepositoryTask = z.infer<typeof RepositoryTask>;

/** Whom commits are attributed to. */
export const CommitAuthor = z.object({ name: z.string(), email: z.string() });
export type CommitAuthor = z.infer<typeof CommitAuthor>;

/** How a clone came out. */
export const RepositoryClone = z.object({
  branch: z.string().max(255).nullable(),
  /** Null when the repository is empty. */
  commit: GitCommit.nullable(),
  seconds: z.number().nonnegative(),
  /** Where the machine before was, which was never pushed. What was asked for is there instead. */
  missingRef: z.string().max(255).nullable(),
  /** What the work is compared with. Missing from a runtime of before this field. */
  baseBranch: z.string().max(255).nullable().optional(),
  /** Below the working directory of the session. Missing from an earlier runtime too. */
  directory: z.string().max(300).optional(),
});
export type RepositoryClone = z.infer<typeof RepositoryClone>;

/** What came of an action. After `commit` and `push` with the changes as they are then. */
export const RepositoryOutcome = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    changes: RepositoryChanges.nullable(),
    diff: FileDiff.nullable(),
    /** The commit that was made. */
    commit: RepositoryCommit.nullable(),
    /** How many commits were pushed. */
    pushed: Count.nullable(),
    /** After `clone`. */
    clone: RepositoryClone.optional(),
  }),
  z.object({
    ok: z.literal(false),
    problem: RepositoryProblem,
    /** A sentence for the person who asked. */
    error: z.string().max(4_000),
  }),
]);
export type RepositoryOutcome = z.infer<typeof RepositoryOutcome>;

/** An action, which the machine carries out within seconds. Ask again until `outcome` is there. */
export const RepositoryOperation = z.object({
  id: Id,
  /** Null for one from before a session could have several. */
  repositoryId: Id.nullable(),
  action: RepositoryTask,
  /** Null: not done yet. */
  outcome: RepositoryOutcome.nullable(),
  createdAt: Timestamp,
  /** Without an answer until then, it counts as failed. */
  expiresAt: Timestamp,
});
export type RepositoryOperation = z.infer<typeof RepositoryOperation>;

export const PullRequestText = z.strictObject({
  title: z.string().trim().min(1).max(250),
  body: z.string().max(20_000),
  /** When left out: what the settings say. */
  draft: z.boolean().optional(),
});
export type PullRequestText = z.infer<typeof PullRequestText>;

/** What an agent asks about the pull request of its session, with a command on the machine. */
export const PullRequestAsk = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('create'),
    /** What is left out: what a person would be offered. */
    ...PullRequestText.partial().shape,
    /** Null: the base branch of the session. */
    base: GitRef.nullable(),
    /** As the repository is now, because the last report is from the end of the last turn. */
    changes: RepositoryChanges,
  }),
  z.strictObject({ kind: z.literal('view') }),
]);
export type PullRequestAsk = z.infer<typeof PullRequestAsk>;

export const PullRequestAnswer = z.discriminatedUnion('ok', [
  /** Null: there is none. `created`: it was not there before. */
  z.object({ ok: z.literal(true), pullRequest: PullRequest.nullable(), created: z.boolean() }),
  /** A sentence for the agent. */
  z.object({ ok: z.literal(false), error: z.string() }),
]);
export type PullRequestAnswer = z.infer<typeof PullRequestAnswer>;

/** The repository of a session with everything that is known about the work in it. */
export const SessionRepositoryView = z.object({
  /** What the settings allow the session now. */
  access: RepositoryAccess,
  repository: SessionRepository,
  /** As of the last turn or action. Null: nobody looked yet. */
  changes: RepositoryChanges.nullable(),
  changesAt: Timestamp.nullable(),
  /** What the host calls it: "pull request" or "merge request". */
  pullRequestName: z.string(),
  /** To start from. */
  suggestion: z.object({
    commitMessage: z.string(),
    pullRequest: PullRequestText.required(),
  }),
});
export type SessionRepositoryView = z.infer<typeof SessionRepositoryView>;

/** Which repository of a session a request is about. Left out: the first. */
export const SessionRepositoryQuery = z.object({ repositoryId: Id.optional() });
export type SessionRepositoryQuery = z.infer<typeof SessionRepositoryQuery>;

/**
 * Taking a repository out of a session. Git gets no more credentials for it at once. Its files stay on the
 * machine unless they shall be deleted, which needs a running machine.
 */
export const RemoveRepositoryQuery = z.object({ files: z.enum(['keep', 'delete']).default('keep') });
export type RemoveRepositoryQuery = z.infer<typeof RemoveRepositoryQuery>;

/** `operation`: what the machine does about it. Null when there is nothing for it to do. */
export const RepositoryRemoval = z.object({ operation: RepositoryOperation.nullable() });
export type RepositoryRemoval = z.infer<typeof RepositoryRemoval>;

/**
 * How far a clone is, as git says it. First comes the history, then the files of what is checked out.
 * `percent` is null while git does not say.
 */
export const CloneProgress = z.object({
  phase: z.enum(['history', 'files']),
  percent: z.number().int().min(0).max(100).nullable(),
});
export type CloneProgress = z.infer<typeof CloneProgress>;

/** Missing from a runtime of before a session could have several: the first. */
const which = { repositoryId: Id.optional() };

/** What the runtime says about a repository of a turn. The api adds the rest from the database. */
export const RepositoryEvent = z.discriminatedUnion('type', [
  z.object({ ...which, type: z.literal('repository.cloning') }),
  /** Only of a clone that takes longer, and not more than once a second. */
  z.object({ ...which, type: z.literal('repository.clone_progress'), ...CloneProgress.shape }),
  z.object({ ...which, type: z.literal('repository.cloned'), ...RepositoryClone.shape }),
  z.object({ ...which, type: z.literal('repository.clone_failed'), problem: GitCloneProblem }),
  /** The turn left another branch or commit checked out. */
  z.object({
    ...which,
    type: z.literal('repository.moved'),
    branch: z.string().max(255).nullable(),
    commit: GitCommit.nullable(),
  }),
  /** What the turn left behind, when that is something else than before. */
  z.object({ ...which, type: z.literal('repository.changes'), changes: RepositoryChanges }),
]);
export type RepositoryEvent = z.infer<typeof RepositoryEvent>;

/** What a turn needs to have its repository. Holds no credential: git asks for one when it needs it. */
export const TurnRepository = z.object({
  /** Missing from a control plane of before a session could have several. */
  id: Id.optional(),
  host: GitHostKind,
  fullName: z.string(),
  /** Without any credential in it. */
  cloneUrl: z.url({ protocol: /^https?$/ }),
  /** Where the session was, or what was asked for. Null: the default branch. */
  ref: GitRef.nullable(),
  /** When `ref` does not exist any more. Null: the default branch. */
  fallbackRef: GitRef.nullable(),
  /** Whether git may ask the control plane for a credential. */
  authenticated: z.boolean(),
  /** Whom commits are attributed to. */
  author: CommitAuthor.nullable(),
  /** The branch to make after the clone, unless `ref` is one that the session had. Null: none. */
  workBranch: GitRef.nullable().optional(),
  /** Of an earlier clone. Null: the branch that is checked out first, or else the default branch. */
  baseBranch: GitRef.nullable().optional(),
  /** The control plane understands `pull_request.request`, so the agent gets a command for it. */
  agentPullRequests: z.boolean().optional(),
});
export type TurnRepository = z.infer<typeof TurnRepository>;

/** Where git may also ask for a credential outside the clones of the session: `account` of the setting. */
export const TurnGitHost = z.object({
  /** For example `https://github.com`. */
  url: z.url({ protocol: /^https?$/ }),
  /** Whom commits there are attributed to. */
  author: CommitAuthor.nullable(),
});
export type TurnGitHost = z.infer<typeof TurnGitHost>;

/**
 * `app`: the person authorized the App of the installation. `token`: they pasted a personal access token.
 */
export const GitAccountAuth = z.enum(['app', 'token']);
export type GitAccountAuth = z.infer<typeof GitAccountAuth>;

/** Never holds a token. */
export const GitAccountView = z.object({
  id: Id,
  host: GitHostKind,
  auth: GitAccountAuth,
  login: z.string(),
  displayName: z.string().nullable(),
  /** `reconnect_required`: the host does not accept the credential any more. */
  status: z.enum(['connected', 'reconnect_required']),
  /** When it has to be connected again, unless it is used before. Null: not known, or never. */
  expiresAt: Timestamp.nullable(),
  /** Whose it is. Null when they are no longer a member of the organization. */
  user: UserRef.nullable(),
  createdAt: Timestamp,
});
export type GitAccountView = z.infer<typeof GitAccountView>;

/** `owner=all` needs the `git_account.read_all` permission. */
export const GitAccountListQuery = z.object({ owner: z.enum(['me', 'all']).default('me') });
export type GitAccountListQuery = z.infer<typeof GitAccountListQuery>;

export const ConnectGitToken = z.strictObject({
  host: GitHostKind.default('github'),
  token: z
    .string()
    .trim()
    .min(1)
    .max(1_000)
    .regex(/^[\x21-\x7e]*$/, { error: 'must be one line of ASCII text' }),
});
export type ConnectGitToken = z.infer<typeof ConnectGitToken>;

export const StartGitConnect = z.strictObject({ host: GitHostKind.default('github') });
export type StartGitConnect = z.infer<typeof StartGitConnect>;
/** Open the address in the browser that asked for it, before it expires. It works once. */
export const GitConnectStart = z.object({ authorizationUrl: z.url(), expiresAt: Timestamp });
export type GitConnectStart = z.infer<typeof GitConnectStart>;

/** Why an account could not be connected, or a request to the host failed. */
export const GitProblem = z.enum([
  /** The person said no at the host. */
  'access_denied',
  /** It took too long, was used before, or did not start here. */
  'expired',
  /** Another person came back than the one who started, or nobody was signed in to the product. */
  'wrong_user',
  /** The settings or the person's rights changed meanwhile. */
  'not_allowed',
  /** Nobody entered an App. */
  'app_required',
  /** The host does not accept the client ID or secret of the App. */
  'app_refused',
  /** The host does not accept the token or the sign-in. */
  'token_refused',
  /** Not a kind of token that is taken for this host. */
  'token_kind',
  /** The repository does not exist, or the account may not read it. */
  'no_access',
  /** The account reaches the repository, but its token lacks a permission, which is named in the message. */
  'permission_missing',
  /** What somebody typed is not the address of a repository at a host that is known here. */
  'address_unknown',
  /** The owner of the repository wants the token to be authorized for its single sign-on first. */
  'sso_required',
  /** The host did not open a pull request, for example because the branches do not differ. */
  'pull_request_refused',
  'rate_limited',
  'unreachable',
  'unexpected',
]);
export type GitProblem = z.infer<typeof GitProblem>;

/** The query with which the browser comes back to `/o/<org>/settings/git`, or to `/`. */
export const GitConnectResult = z.object({
  connect: z.enum(['success', 'denied', 'failed']),
  /** Missing after a success. */
  reason: GitProblem.optional(),
});
export type GitConnectResult = z.infer<typeof GitConnectResult>;

/** What the caller can do with a host here and now. */
export const GitHostView = z.object({
  host: GitHostKind,
  name: z.string(),
  webUrl: z.string(),
  enabled: z.boolean(),
  /** Whether people can connect with an App here. Otherwise they paste a token. */
  appSupported: z.boolean(),
  /** Whether "Connect" works: an App is known, of the organization or of the installation. */
  appAvailable: z.boolean(),
  /** Where people choose the repositories that the App may reach. Null without an App. */
  installUrl: z.string().nullable(),
  personalTokensAllowed: z.boolean(),
  /** Where people make a personal access token. */
  newTokenUrl: z.string(),
  publicUrlsAllowed: z.boolean(),
  /** Owners whose repositories may be used. Empty: all of them. */
  allowedOwners: z.array(z.string()),
});
export type GitHostView = z.infer<typeof GitHostView>;

/** The App with which people connect. Never holds its secret. */
export const GitAppView = z.object({
  host: GitHostKind,
  /** What has to be registered as the callback URL of the App. */
  callbackUrl: z.string(),
  /** Of this organization. Null: none was entered. */
  app: z.object({ slug: z.string(), clientId: z.string(), updatedAt: Timestamp }).nullable(),
  /** Whether the installation has one, which is used when the organization has none. */
  installationHasApp: z.boolean(),
});
export type GitAppView = z.infer<typeof GitAppView>;

export const PutGitApp = z.strictObject({
  /** The name in the App's address: `https://github.com/apps/<slug>`. */
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/, {
      error: 'use the name in the address of the App: small letters, digits and hyphens',
    }),
  clientId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{1,200}$/, { error: 'must be the client ID, not the App ID' }),
  /** Leave it out to keep the stored one of the same client ID. */
  clientSecret: z
    .string()
    .trim()
    .regex(/^[\x21-\x7e]{1,1000}$/)
    .optional(),
});
export type PutGitApp = z.infer<typeof PutGitApp>;

export const GitRepository = z.object({
  fullName: z.string(),
  private: z.boolean(),
  defaultBranch: z.string(),
  description: z.string().nullable(),
  /** When somebody last pushed. */
  pushedAt: Timestamp.nullable(),
  /** Nothing can be pushed there any more. */
  archived: z.boolean(),
  fork: z.boolean(),
  /** Whether the person may push, whatever their token may. Null: the host did not say. */
  canPush: z.boolean().nullable(),
});
export type GitRepository = z.infer<typeof GitRepository>;

export const GitRepositoryQuery = PageQuery.extend({
  /** Part of the name. */
  query: z.string().trim().max(200).optional(),
  /** Asks the host again instead of giving what it said a minute ago. */
  fresh: z.stringbool().optional(),
});
export type GitRepositoryQuery = z.infer<typeof GitRepositoryQuery>;

/** The one pushed to last comes first. */
export const GitRepositoryList = z.object({
  items: z.array(GitRepository),
  nextCursor: z.string().nullable(),
  /** The account reaches more than were looked at. Search for the whole `owner/name` to find those. */
  truncated: z.boolean(),
});
export type GitRepositoryList = z.infer<typeof GitRepositoryList>;

/**
 * What somebody typed or pasted to name a repository: `owner/name`, the address of its page or of a branch,
 * a file, a commit or a pull request in it, or what git clones, over HTTPS or SSH.
 */
export const ResolveGitAddress = z.strictObject({
  address: z.string().trim().min(1).max(2_000),
  /** For `owner/name`, which does not say where it is. An address of another host wins. */
  host: GitHostKind.optional(),
  /** One of the person's own, which is tried first. */
  accountId: Id.optional(),
});
export type ResolveGitAddress = z.infer<typeof ResolveGitAddress>;

/** A repository that a session can have, as somebody named it. */
export const ResolvedGitAddress = z.object({
  host: GitHostKind,
  repository: GitRepository,
  /** The account that reads it. Null: anybody may, and it is cloned without an account. */
  accountId: Id.nullable(),
  /** The branch, tag or commit that the address points into. Null: it names none. */
  ref: z.string().nullable(),
});
export type ResolvedGitAddress = z.infer<typeof ResolvedGitAddress>;

/** What came of trying an account at its host. */
export const GitAccountCheck = z.object({
  account: GitAccountView,
  /** Where it was tried. Null: it reaches no repository on which that is possible. */
  repository: z.string().nullable(),
  /** What the token lacks, in the words of the host, as "Pull requests: Read and write". */
  missing: z.array(z.string()),
  /** How many repositories it lists, and how many of them are private. */
  repositories: z.object({ total: z.number().int(), private: z.number().int(), truncated: z.boolean() }),
});
export type GitAccountCheck = z.infer<typeof GitAccountCheck>;
export const CheckGitAccount = z.strictObject({ repository: GitRepositoryName.optional() });
export type CheckGitAccount = z.infer<typeof CheckGitAccount>;

export const GitBranch = z.object({ name: z.string(), commit: z.string() });
export type GitBranch = z.infer<typeof GitBranch>;
export const GitBranchQuery = PageQuery.extend({
  repository: GitRepositoryName,
  /** The start of the name. */
  query: z.string().trim().max(200).optional(),
});
export type GitBranchQuery = z.infer<typeof GitBranchQuery>;

/** An owner at a host, for example `github/acme`. On GitLab a group, with everything in it. */
export const GitOwner = z
  .string()
  .max(300)
  .regex(
    /^(?:github\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})|gitlab\/[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*)$/,
    { error: 'must be like github/owner or gitlab/group' },
  );
