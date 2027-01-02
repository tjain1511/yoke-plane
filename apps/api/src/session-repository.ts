import {
  type CloneProgress,
  type CommitAuthor,
  GitCloneProblem,
  type PullRequest,
  type PullRequestText,
  type RepositoryAction,
  type RepositoryChanges,
  type RepositoryOperation,
  type RepositoryOutcome,
  type RepositoryEvent,
  type RepositoryProblem,
  type RepositoryRemoval,
  type RepositoryRequest,
  type RepositoryTask,
  type RemoveRepositoryQuery,
  type Session,
  SessionRepository,
  type SessionRepositoryInput,
  type SessionRepositoryView,
  type StoredSessionEvent,
} from '@yoke/contracts';
import {
  appendEvent,
  claimPullRequest,
  createRepositoryOperation,
  finishRepositoryOperation,
  getCurrentMachine,
  getGitAccount,
  getRepositoryChanges,
  getSession,
  getSessionRepositories,
  type GitAccount,
  type HeldRepository,
  insertSessionRepository,
  listOpenRepositoryOperations,
  listRunningActivities,
  listUnfinishedTurns,
  lockSession,
  releasePullRequest,
  removeSessionRepository,
  requestRepositoryWork,
  type RuntimeBinding,
  setRepositoryChanges,
  takeRepositoryOperations,
  type StoredRepositoryOperation,
  type TenantScope,
  touchSession,
  type Trx,
  updateSessionRepository,
  withTenant,
} from '@yoke/db';
import { commitAuthor, gitDenial, type ResolvedSettings } from '@yoke/domain';
import type { HostPullRequest } from '@yoke/git-hosts';
import { appendUserAction, type UserAction } from './audit.ts';
import type { ApiConfig } from './config.ts';
import type { ApiDependencies } from './dependencies.ts';
import type { GitAccounts } from './git-accounts.ts';
import { answered } from './git-errors.ts';
import { gitHostOf } from './git-hosts.ts';
import {
  chooseAnotherRepository,
  needsReconnect,
  recordRepository,
  requireGitUse,
  turnRepository,
} from './git-repositories.ts';
import { ApiError, notFound } from './http/errors.ts';
import type { Action, Caller } from './http/tenant.ts';
import { loadSettings } from './settings.ts';

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config'> & { git: GitAccounts };

/** How long the machine has. Reading asks the host too, and hooks of a repository can run its tests. */
const SECONDS: Record<RepositoryTask['kind'], number> = {
  refresh: 45,
  diff: 20,
  commit: 180,
  push: 180,
  // As long as a turn has for it.
  clone: 20 * 60,
  forget: 60,
};
/** For the way there and back. */
const MARGIN_MS = 5_000;
/** Actions of one session that wait at once. */
const MAX_WAITING = 5;
/** After that, a request to open a pull request counts as lost. */
const PULL_REQUEST_MS = 60_000;
/** Whoever looks again before that gets what is known. */
const FRESH_MS = 10_000;

const notReady = (problem: RepositoryProblem, message: string) =>
  new ApiError('repository_not_ready', message, { details: { problem } });

/** Which repository is meant. Without one of its ID: the first of the session. */
export interface RepositoryPlace {
  sessionId: string;
  repositoryId?: string | null | undefined;
}

const findRepository = async (
  trx: Trx,
  tenant: TenantScope,
  { sessionId, repositoryId = null }: RepositoryPlace,
): Promise<HeldRepository | undefined> =>
  (await getSessionRepositories(trx, tenant, [sessionId]))
    .get(sessionId)
    ?.find(({ id }) => repositoryId === null || id === repositoryId);

export async function repositoryOf(
  trx: Trx,
  tenant: TenantScope,
  place: RepositoryPlace,
): Promise<HeldRepository> {
  const held = await findRepository(trx, tenant, place);
  if (!held) throw notFound('repository');
  return held;
}
/** Without what only the platform knows. */
const shown = (held: HeldRepository): SessionRepository => SessionRepository.parse(held);

const settingsFor = (trx: Trx, tenant: TenantScope, config: ApiConfig, session: Session) =>
  loadSettings(trx, tenant, config, { projectId: session.projectId, userId: session.ownerUserId });

// ---------------------------------------------------------------- What is known

export async function repositoryView(
  { trx, ctx }: Pick<Action, 'trx' | 'ctx'>,
  config: ApiConfig,
  session: Session,
  { orgSlug, repositoryId }: { orgSlug: string; repositoryId?: string | undefined },
): Promise<SessionRepositoryView> {
  const held = await repositoryOf(trx, ctx, { sessionId: session.id, repositoryId });
  const report = await getRepositoryChanges(trx, ctx, held.id);
  const settings = await settingsFor(trx, ctx, config, session);
  return {
    access: settings['git.repositoryAccess'].value,
    repository: shown(held),
    changes: report?.changes ?? null,
    changesAt: report?.at.toISOString() ?? null,
    pullRequestName: gitHostOf(config, held.host).pullRequestName,
    suggestion: {
      commitMessage: session.title,
      pullRequest: {
        ...suggestedText(config, session, report?.changes, orgSlug),
        draft: settings['git.draftPullRequests'].value,
      },
    },
  };
}

/** What a pull request says unless somebody says something else. */
export const suggestedText = (
  config: Pick<ApiConfig, 'YOKE_PUBLIC_URL'>,
  session: Session,
  changes: RepositoryChanges | undefined,
  orgSlug: string,
): Pick<PullRequestText, 'title' | 'body'> => ({
  title: session.title,
  body: pullRequestBody(
    session,
    changes,
    new URL(`/o/${orgSlug}/sessions/${session.id}`, config.YOKE_PUBLIC_URL),
  ),
});

/** Text of others, so that it cannot be more than text. */
const plain = (text: string) => text.replaceAll(/[\\`*_[\]<>@#|]/g, (character) => `\\${character}`);

function pullRequestBody(session: Session, changes: RepositoryChanges | undefined, url: URL): string {
  const subjects = (changes?.commits ?? []).map(({ subject }) => `- ${plain(subject)}`).reverse();
  const more = (changes?.counts.ahead ?? 0) - subjects.length;
  if (more > 0) subjects.unshift(`- ${String(more)} earlier commits`);
  return [
    ...(subjects.length > 0 ? [`Commits:\n\n${subjects.join('\n')}`] : []),
    `Made in the session [${plain(session.title)}](${url.href}).`,
  ].join('\n\n');
}

// ---------------------------------------------------------------- Asking the machine

/** Without an answer in time, the machine has not done it, or nobody knows. */
export const viewOperation = (operation: StoredRepositoryOperation, now: Date): RepositoryOperation => ({
  id: operation.id,
  repositoryId: operation.repositoryId,
  action: operation.action,
  outcome:
    operation.outcome ??
    (operation.expiresAt > now
      ? null
      : {
          ok: false,
          problem: 'timed_out',
          error: 'the machine did not answer in time; look again before you repeat it',
        }),
  createdAt: operation.createdAt.toISOString(),
  expiresAt: operation.expiresAt.toISOString(),
});

/** Asks the machine of a session from `writableSession` to do something with a repository on it. */
export async function askRepository(
  { trx, ctx, now }: Action,
  config: ApiConfig,
  session: Session,
  { action, repositoryId }: { action: RepositoryAction; repositoryId?: string | undefined },
): Promise<RepositoryOperation> {
  if (session.status !== 'open') throw new ApiError('session_closed', 'the session is archived');
  const held = await repositoryOf(trx, ctx, { sessionId: session.id, repositoryId });
  const machine = await getCurrentMachine(trx, ctx, session.id);
  if (machine?.status !== 'running') {
    throw new ApiError('machine_not_running', 'the machine is not running; the next message starts it');
  }
  const isThere = held.status === 'ready' && held.generation === machine.generation;
  const waiting = await listOpenRepositoryOperations(trx, ctx, { sessionId: session.id, now });
  if (action.kind === 'clone') {
    if (isThere) throw notReady('busy', 'the repository is on the machine already');
    const isAsked = waiting.some((one) => one.action.kind === 'clone' && one.repositoryId === held.id);
    if (isAsked) throw notReady('busy', 'the machine is cloning it already');
  } else if (!isThere) {
    throw notReady('not_cloned', 'the repository is not on this machine yet; the next message clones it');
  }
  const settings = await settingsFor(trx, ctx, config, session);
  const changesIt = action.kind === 'commit' || action.kind === 'push';
  if (changesIt) {
    if (await isAgentAtWork(trx, ctx, session.id)) {
      throw new ApiError('session_busy', 'the agent is working; wait until it is done, or stop it');
    }
    // Before the machine finds out: it would get no credential.
    if (action.kind === 'push') await requireAccount(trx, ctx, settings, held, now);
  }
  const isChanged = waiting.some(({ action: { kind } }) => kind === 'commit' || kind === 'push');
  // A clone has a lane of its own on the machine, and there is at most one for each repository.
  const others = waiting.filter(({ action: { kind } }) => kind !== 'clone');
  if ((changesIt && isChanged) || (action.kind !== 'clone' && others.length >= MAX_WAITING)) {
    throw notReady('busy', 'the machine still works on the last request; try again in a moment');
  }
  let author = null;
  if (action.kind === 'commit') {
    const account = held.accountId === null ? undefined : await getGitAccount(trx, ctx, held.accountId);
    const own = account ? gitHostOf(config, held.host).author({ ...account, id: account.hostUserId }) : null;
    author = commitAuthor(settings, own);
  }
  const place = { session, repositoryId: held.id, machineId: machine.id };
  return createTask({ trx, ctx, now }, place, action, author);
}

async function createTask(
  { trx, ctx, now }: Pick<Action, 'trx' | 'ctx' | 'now'>,
  { session, repositoryId, machineId }: { session: Session; repositoryId: string; machineId: string },
  action: RepositoryTask,
  author: CommitAuthor | null = null,
): Promise<RepositoryOperation> {
  const operation = await createRepositoryOperation(trx, ctx, {
    ...{ sessionId: session.id, repositoryId, machineId },
    ...{ via: ctx.via ?? null, action, author },
    expiresAt: new Date(now.getTime() + SECONDS[action.kind] * 1000 + MARGIN_MS),
    now,
  });
  await touchSession(trx, ctx, session.id, now);
  await requestRepositoryWork(trx, ctx, machineId);
  return viewOperation(operation, now);
}

// ---------------------------------------------------------------- Which repositories there are

const nameOf = ({ host, fullName }: SessionRepository) => `${host}/${fullName}`;

/**
 * Gives a session from `writableSession` another repository. A running machine clones it at once, any other
 * one before the next turn. The agent is told with the next message.
 */
export async function addRepository(
  call: Action,
  config: ApiConfig,
  session: Session,
  input: SessionRepositoryInput,
): Promise<SessionRepository> {
  const { trx, ctx, now } = call;
  if (session.status !== 'open') throw new ApiError('session_closed', 'the session is archived');
  const settings = await settingsFor(trx, ctx, config, session);
  const all = (await getSessionRepositories(trx, ctx, [session.id])).get(session.id) ?? [];
  const chosen = await chooseAnotherRepository(call, config, settings, all, input);
  const repositoryId = await insertSessionRepository(trx, ctx, { session, repository: chosen, now });
  const held = await repositoryOf(trx, ctx, { sessionId: session.id, repositoryId });
  const repository = shown(held);
  await appendEvent(trx, ctx, {
    sessionId: session.id,
    event: { v: 1, type: 'repository.added', repository },
  });
  const target = { type: 'session', id: session.id };
  const detail = { repository: nameOf(held) };
  await appendUserAction(trx, { ...ctx, action: 'repository.add', target, detail }, now);
  const machine = await getCurrentMachine(trx, ctx, session.id);
  if (machine?.status === 'running') {
    await createTask(call, { session, repositoryId, machineId: machine.id }, { kind: 'clone' });
  }
  return repository;
}

/** Takes a repository out of a session from `writableSession`. From then on git gets no credential for it. */
export async function removeRepository(
  call: Action,
  session: Session,
  { repositoryId, files }: RemoveRepositoryQuery & { repositoryId: string },
): Promise<RepositoryRemoval> {
  const { trx, ctx, now } = call;
  if (session.status !== 'open') throw new ApiError('session_closed', 'the session is archived');
  const held = await repositoryOf(trx, ctx, { sessionId: session.id, repositoryId });
  const machine = await getCurrentMachine(trx, ctx, session.id);
  const deleteFiles = files === 'delete';
  if (deleteFiles) {
    if (machine?.status !== 'running') {
      throw new ApiError('machine_not_running', 'files can only be deleted while the machine runs');
    }
    if (await isAgentAtWork(trx, ctx, session.id)) {
      throw new ApiError('session_busy', 'the agent is working; wait until it is done, or stop it');
    }
  }
  await removeSessionRepository(trx, ctx, held.id, now);
  await appendEvent(trx, ctx, {
    sessionId: session.id,
    event: { v: 1, type: 'repository.removed', repository: shown(held), deleteFiles },
  });
  const target = { type: 'session', id: session.id };
  const detail = { repository: nameOf(held), deleteFiles };
  await appendUserAction(trx, { ...ctx, action: 'repository.remove', target, detail }, now);
  if (machine?.status !== 'running') return { operation: null };
  const place = { session, repositoryId, machineId: machine.id };
  return { operation: await createTask(call, place, { kind: 'forget', deleteFiles }) };
}

// ---------------------------------------------------------------- What the machine gets and answers

/** What the runtime is told. The margin is for the answer. */
export const secondsFor = ({ action }: StoredRepositoryOperation): number => SECONDS[action.kind];

/**
 * What this machine has to be asked now. A clone counts as begun with that. A runtime of before it could
 * clone between turns is asked for nothing of the kind: its next turn does it.
 */
export async function dueRequests(
  { db, clock, config }: Pick<Deps, 'db' | 'clock' | 'config'>,
  binding: RuntimeBinding,
  { clones }: { clones: boolean },
): Promise<RepositoryRequest[]> {
  return withTenant(db, binding, async (trx) => {
    const now = clock.now();
    const { sessionId } = binding;
    const operations = await takeRepositoryOperations(trx, binding, now);
    const requests: RepositoryRequest[] = [];
    for (const operation of operations) {
      const { id: requestId, repositoryId, action, author } = operation;
      const request: RepositoryRequest = {
        type: 'repository.request',
        requestId,
        ...(repositoryId !== null && { repositoryId }),
        ...{ action, author, maxSeconds: secondsFor(operation) },
      };
      if (action.kind !== 'clone' && action.kind !== 'forget') {
        requests.push(request);
        continue;
      }
      const giveUp = (error: string) =>
        finishRepositoryOperation(trx, binding, {
          operationId: requestId,
          outcome: { ok: false, problem: 'not_cloned', error },
          now,
        });
      if (!clones) {
        await giveUp('this machine does it with the next message');
        continue;
      }
      if (action.kind === 'forget') {
        requests.push(request);
        continue;
      }
      const session = await getSession(trx, binding, sessionId);
      const held = await findRepository(trx, binding, { sessionId, repositoryId });
      if (!session || !held) {
        await giveUp('the repository was removed from the session');
        continue;
      }
      const cloning = { type: 'repository.cloning', repositoryId: held.id } as const;
      const event = await recordRepository(trx, binding, null, cloning, now);
      if (event) await appendEvent(trx, binding, { sessionId, event });
      const settings = await settingsFor(trx, binding, config, session);
      const repository = await turnRepository(trx, binding, config, settings, held);
      requests.push({ ...request, repository });
    }
    return requests;
  });
}

/** What a finished clone means for the repository. Null: it is as it was. */
function cloneEvent(outcome: RepositoryOutcome): RepositoryEvent | null {
  if (outcome.ok) return outcome.clone ? { type: 'repository.cloned', ...outcome.clone } : null;
  // Nothing was tried.
  if (outcome.problem === 'not_cloned') return null;
  const { data: problem = 'failed' } = GitCloneProblem.safeParse(outcome.problem);
  return { type: 'repository.clone_failed', problem };
}

/** Tells how far a clone between turns is. */
export async function noteProgress(
  { db, clock }: Pick<Deps, 'db' | 'clock'>,
  binding: RuntimeBinding,
  { repositoryId, phase, percent }: CloneProgress & { repositoryId: string },
): Promise<void> {
  const { sessionId } = binding;
  await withTenant(db, binding, async (trx) => {
    if (!(await lockSession(trx, binding, sessionId))) return;
    const said = { type: 'repository.clone_progress', repositoryId, phase, percent } as const;
    const event = await recordRepository(trx, binding, null, said, clock.now());
    if (event) await appendEvent(trx, binding, { sessionId, event });
  });
}

/**
 * Keeps what a machine answered, with everything that follows from it. Undefined for an answer that
 * nobody waits for.
 */
export async function finishOperation(
  { db, clock }: Pick<Deps, 'db' | 'clock'>,
  binding: RuntimeBinding,
  { requestId, outcome }: { requestId: string; outcome: RepositoryOutcome },
): Promise<{ operation: StoredRepositoryOperation; pullRequest: PullRequest | null } | undefined> {
  const { sessionId } = binding;
  return withTenant(db, binding, async (trx) => {
    const now = clock.now();
    if (!(await lockSession(trx, binding, sessionId))) return undefined;
    const operation = await finishRepositoryOperation(trx, binding, { operationId: requestId, outcome, now });
    if (!operation) return undefined;
    const add = (event: StoredSessionEvent) => appendEvent(trx, binding, { sessionId, event });
    const { action } = operation;
    const place = { sessionId, repositoryId: operation.repositoryId };
    const found = await findRepository(trx, binding, place);
    // Somebody took it out of the session meanwhile.
    if (!found) return { operation, pullRequest: null };
    const { id: repositoryId } = found;
    if (action.kind === 'clone') {
      const change = cloneEvent(outcome);
      const event = change && (await recordRepository(trx, binding, null, { ...change, repositoryId }, now));
      if (event) await add(event);
    }
    if (outcome.ok && outcome.changes) {
      const { changes, commit, pushed } = outcome;
      const before = await getRepositoryChanges(trx, binding, repositoryId);
      await setRepositoryChanges(trx, binding, repositoryId, { changes, now });
      const repository = shown(await repositoryOf(trx, binding, place));
      if (commit) await add({ v: 1, type: 'repository.committed', commit, repository });
      if (pushed !== null && changes.branch !== null) {
        await add({ v: 1, type: 'repository.pushed', branch: changes.branch, commits: pushed, repository });
      }
      if (JSON.stringify(before?.changes.counts) !== JSON.stringify(changes.counts)) {
        await add({ v: 1, type: 'repository.changes', turnId: null, repositoryId, counts: changes.counts });
      }
    }
    const held = await repositoryOf(trx, binding, place);
    if (action.kind === 'commit' || action.kind === 'push') {
      const { ok } = outcome;
      await appendUserAction(
        trx,
        {
          organizationId: binding.organizationId,
          userId: operation.requestedBy,
          ...(operation.via && { via: operation.via }),
          action: `repository.${action.kind}`,
          target: { type: 'session', id: sessionId },
          outcome: ok ? 'ok' : 'failed',
          detail: {
            repository: `${held.host}/${held.fullName}`,
            branch: held.branch,
            ...(ok ? { commit: held.commit } : { problem: outcome.problem }),
            ...(ok && outcome.pushed !== null && { commits: outcome.pushed }),
          },
        },
        now,
      );
    }
    return { operation, pullRequest: held.pullRequest ?? null };
  });
}

// ---------------------------------------------------------------- Pull requests

/** The account that the session works with, if its settings still allow it. */
async function requireAccount(
  trx: Trx,
  tenant: TenantScope,
  settings: ResolvedSettings,
  held: HeldRepository,
  now: Date,
): Promise<GitAccount> {
  if (!held.usesAccount) {
    throw new ApiError('git_account_required', 'this session was started without a git account');
  }
  const account = held.accountId === null ? undefined : await getGitAccount(trx, tenant, held.accountId);
  if (!account || account.revokedAt || needsReconnect(account, now)) {
    throw new ApiError('git_account_required', 'the git account of this session has to be connected again');
  }
  requireGitUse(settings, { host: held.host, auth: account.auth, fullName: held.fullName });
  return account;
}

async function keepPullRequest(
  trx: Trx,
  tenant: TenantScope,
  place: { sessionId: string; repositoryId: string },
  { pullRequest: found, now }: { pullRequest: HostPullRequest; now: Date },
): Promise<PullRequest> {
  const { sessionId, repositoryId } = place;
  const before = (await repositoryOf(trx, tenant, place)).pullRequest ?? null;
  const pullRequest = { ...found, refreshedAt: now.toISOString() };
  await updateSessionRepository(trx, tenant, repositoryId, { pullRequest, now });
  const same =
    before !== null &&
    (['number', 'url', 'title', 'state', 'draft', 'checks', 'head', 'base'] as const).every(
      (key) => before[key] === pullRequest[key],
    );
  if (!same) {
    const repository = shown(await repositoryOf(trx, tenant, place));
    await appendEvent(trx, tenant, {
      sessionId,
      event: {
        v: 1,
        type: 'repository.pull_request',
        before: before?.number === pullRequest.number ? before.state : null,
        repository,
      },
    });
  }
  return pullRequest;
}

/** Runs a part of a request in a transaction of its own, because the host is asked in between. */
export type InSession = <T>(work: (call: Action, session: Session) => Promise<T>) => Promise<T>;

/** Opens a pull request from the branch of the session. When one is open already, nothing happens. */
export async function openPullRequest(
  { config, git }: Pick<Deps, 'config' | 'git'>,
  inSession: InSession,
  { title, body, draft }: PullRequestText,
  {
    repositoryId: wanted,
    base: otherBase,
    detail = {},
  }: {
    repositoryId?: string | undefined;
    /** Another one than that of the session. */
    base?: string | null;
    /** More for the audit log. */
    detail?: Record<string, unknown>;
  } = {},
): Promise<{ created: boolean }> {
  const planned = await inSession(async ({ trx, ctx, now }, session) => {
    const held = await repositoryOf(trx, ctx, { sessionId: session.id, repositoryId: wanted });
    if (held.pullRequest?.state === 'open' && held.pullRequest.head === held.branch) return undefined;
    const settings = await settingsFor(trx, ctx, config, session);
    const account = await requireAccount(trx, ctx, settings, held, now);
    const changes = (await getRepositoryChanges(trx, ctx, held.id))?.changes;
    const { branch: head } = held;
    const base = otherBase ?? held.baseBranch ?? null;
    if (head === null || base === null || head === base) {
      throw notReady('no_work_branch', 'the session is not on a branch of its own');
    }
    if (!changes?.published || changes.branch !== head) {
      throw notReady('nothing_to_push', `push the branch ${head} first`);
    }
    // They are counted from the base branch of the session.
    if (base === held.baseBranch && changes.counts.ahead === 0) {
      throw notReady('nothing_to_push', `the branch ${head} has no commits that ${base} does not have`);
    }
    const since = new Date(now.getTime() - PULL_REQUEST_MS);
    if (!(await claimPullRequest(trx, ctx, held.id, { since, now }))) {
      throw notReady('busy', 'it is being opened already');
    }
    const input = { head, base, title, body, draft: draft ?? settings['git.draftPullRequests'].value };
    return { account, input, fullName: held.fullName, repositoryId: held.id, tenant: ctx };
  });
  if (!planned) return { created: false };
  const { account, input, fullName, repositoryId, tenant } = planned;
  const audit = (
    ctx: Caller,
    session: Session,
    more: Pick<UserAction, 'outcome' | 'detail'>,
  ): UserAction => ({
    ...ctx,
    action: 'repository.pull_request',
    target: { type: 'session', id: session.id },
    ...more,
    detail: {
      repository: `${account.host}/${fullName}`,
      head: input.head,
      base: input.base,
      ...detail,
      ...more.detail,
    },
  });
  let opened;
  try {
    opened = await answered(git.openPullRequest(tenant, account, fullName, input));
  } catch (error) {
    await inSession(async ({ trx, ctx, now }, session) => {
      await releasePullRequest(trx, ctx, repositoryId);
      const code = error instanceof ApiError ? error.code : 'internal';
      const reason = error instanceof ApiError ? error.details?.['reason'] : undefined;
      await appendUserAction(trx, audit(ctx, session, { outcome: 'failed', detail: { code, reason } }), now);
    });
    throw error;
  }
  const { pullRequest, created } = opened;
  await inSession(async ({ trx, ctx, now }, session) => {
    await keepPullRequest(trx, ctx, { sessionId: session.id, repositoryId }, { pullRequest, now });
    await releasePullRequest(trx, ctx, repositoryId);
    const { number, draft: isDraft } = pullRequest;
    await appendUserAction(trx, audit(ctx, session, { detail: { number, draft: isDraft, created } }), now);
  });
  return { created };
}

/**
 * Asks the host how the pull request of a repository stands. Nothing happens when it has none, when it was
 * asked a moment ago, or when the account may not be used any more.
 */
export async function refreshPullRequest(
  { db, clock, config, git }: Deps,
  tenant: TenantScope,
  { sessionId, repositoryId: wanted }: RepositoryPlace,
  { force = false }: { force?: boolean } = {},
): Promise<void> {
  const planned = await withTenant(db, tenant, async (trx) => {
    const now = clock.now();
    const session = await getSession(trx, tenant, sessionId);
    const held = await findRepository(trx, tenant, { sessionId, repositoryId: wanted });
    if (!session || !held?.pullRequest || held.accountId === null) return undefined;
    const { number, refreshedAt } = held.pullRequest;
    if (!force && now.getTime() - new Date(refreshedAt).getTime() < FRESH_MS) return undefined;
    const account = await getGitAccount(trx, tenant, held.accountId);
    if (!account || needsReconnect(account, now) || account.userId !== session.ownerUserId) return undefined;
    const settings = await settingsFor(trx, tenant, config, session);
    const { fullName } = held;
    if (gitDenial(settings, { host: held.host, auth: account.auth, fullName })) return undefined;
    return { account, fullName, number, repositoryId: held.id };
  });
  if (!planned) return;
  const { account, fullName, number, repositoryId } = planned;
  const pullRequest = await answered(git.getPullRequest(tenant, account, fullName, number));
  await withTenant(db, tenant, async (trx) => {
    if (!(await lockSession(trx, tenant, sessionId))) return;
    const place = { sessionId, repositoryId };
    const held = await repositoryOf(trx, tenant, place);
    // Another one was opened meanwhile.
    if (held.pullRequest?.number !== number) return;
    await keepPullRequest(trx, tenant, place, { pullRequest, now: clock.now() });
  });
}

/** A command that runs on next to an agent that has nothing to do, such as a server, does not count. */
async function isAgentAtWork(trx: Trx, tenant: TenantScope, sessionId: string): Promise<boolean> {
  for (const { id, waitingSince } of await listUnfinishedTurns(trx, tenant, sessionId)) {
    if (waitingSince === null) return true;
    const running = await listRunningActivities(trx, tenant, id);
    if (running.some(({ kind }) => kind === 'subagent')) return true;
  }
  return false;
}
