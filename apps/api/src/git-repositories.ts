import {
  type CreateSession,
  type GitAccountAuth,
  type GitHostKind,
  GitRef,
  isAtGitHost,
  MAX_SESSION_REPOSITORIES,
  type RepositoryEvent,
  type Session,
  type SessionRepositoryInput,
  SessionRepository,
  type StoredSessionEvent,
  type TurnGitHost,
  type TurnRepository,
  type TurnStart,
} from '@yoke/contracts';
import {
  getGitAccount,
  getSessionRepositories,
  type GitAccount,
  type HeldRepository,
  listGitAccounts,
  type NewSessionRepository,
  type RuntimeBinding,
  setRepositoryChanges,
  type TenantScope,
  type Trx,
  updateSessionRepository,
  clearRepositoryChanges,
} from '@yoke/db';
import { commitAuthor, gitDenial, isSameRepository, refToClone, type ResolvedSettings } from '@yoke/domain';
import { type GitHostConfig, gitHostOf } from './git-hosts.ts';
import { ApiError, notFound } from './http/errors.ts';
import { type Action, requirePermission } from './http/tenant.ts';
import { refusedBy } from './settings.ts';

const REFUSALS = {
  'git.enabledHosts': 'repositories of this host are not allowed here',
  'git.allowPersonalTokens': 'git accounts connected with a personal access token are not allowed here',
  'git.allowPublicUrls': 'repositories cannot be cloned by their address here; use a git account',
  'git.allowedOwners': 'repositories of this owner are not allowed here',
} as const;

/** Refuses a host, a way to sign in or a repository that the settings do not allow. */
export function requireGitUse(
  settings: ResolvedSettings,
  use: { host: GitHostKind; auth: GitAccountAuth | null; fullName?: string },
): void {
  const denied = gitDenial(settings, use);
  if (!denied) return;
  const setting = denied.setting as keyof typeof REFUSALS;
  throw refusedBy('not_allowed_by_policy', REFUSALS[setting], setting, settings[setting]);
}

/** Whether the person has to connect it again: the host refused it, or it ran out. */
export const needsReconnect = (
  { reconnectRequired, expiresAt }: Pick<GitAccount, 'reconnectRequired' | 'expiresAt'>,
  now: Date,
): boolean => reconnectRequired || (expiresAt !== null && expiresAt <= now);

/**
 * Checks the repository that a new session wants, without asking the host: whether it can be cloned
 * turns out on the machine, where the person can see it.
 */
export async function chooseRepository(
  { trx, ctx, now }: Action,
  config: GitHostConfig,
  settings: ResolvedSettings,
  { host: kind, url, fullName, accountId, ref }: SessionRepositoryInput,
  /** Where it is in the request, for the message. */
  at = '',
): Promise<NewSessionRepository> {
  const host = gitHostOf(config, kind);
  const invalid = (path: string, message: string) =>
    invalidRequest(at === '' ? path : `${at}.${path}`, message);
  const chosen = (name: string, account: GitAccount | null): NewSessionRepository => {
    requireGitUse(settings, { host: kind, auth: account?.auth ?? null, fullName: name });
    return {
      host: kind,
      fullName: name,
      url: host.pageUrl(name),
      accountId: account?.id ?? null,
      requestedRef: ref ?? null,
      // Without an account nothing can be pushed anyway.
      ...(account &&
        settings['git.branchPerSession'].value && { branchPattern: settings['git.branchPattern'].value }),
    };
  };
  if (url !== undefined) {
    const found = host.parseAddress(url);
    if (!found) throw invalid('url', `must be like ${host.pageUrl('owner/name')}`);
    // The address of a branch or a file in it names the branch, unless that is not clear.
    const { fullName: name, at } = found;
    const named = at?.kind === 'commit' ? at.commit : at?.kind === 'path' ? at.path : undefined;
    if (ref === undefined && named?.includes('/')) {
      throw invalid('ref', 'name the branch, which this address does not tell apart from a path');
    }
    return { ...chosen(name, null), requestedRef: ref ?? named ?? null };
  }
  if (fullName === undefined || !host.isRepositoryName(fullName)) {
    throw invalid('fullName', 'must be like owner/name');
  }
  requirePermission({ ctx }, 'git_account.use');
  if (accountId !== undefined) {
    const account = await getGitAccount(trx, ctx, accountId);
    if (account?.userId !== ctx.userId || !isAtGitHost(account, kind) || account.revokedAt) {
      throw notFound('git account');
    }
    if (needsReconnect(account, now)) {
      throw new ApiError('git_account_required', `the ${host.name} account has to be connected again`);
    }
    return chosen(fullName, account);
  }
  const account = await lastAccount(trx, ctx, settings, { userId: ctx.userId, host: kind, now });
  if (!account) {
    throw new ApiError('git_account_required', `connect a ${host.name} account to use its repositories`);
  }
  return chosen(fullName, account);
}

/** The account that the person connected last at a host. One that the settings do not allow only if there is no other. */
async function lastAccount(
  trx: Trx,
  tenant: TenantScope,
  settings: ResolvedSettings,
  { userId, host, now }: { userId: string; host: GitHostKind; now: Date },
): Promise<GitAccount | undefined> {
  const accounts = await listGitAccounts(trx, tenant, { userId });
  const usable = accounts.filter((account) => isAtGitHost(account, host) && !needsReconnect(account, now));
  return usable.find(({ auth }) => !gitDenial(settings, { host, auth })) ?? usable[0];
}

/**
 * The account with which a session reaches repositories that were not chosen for it, where the setting
 * `git.repositoryAccess` lets it: the one that it uses at this host already, or else the owner's last.
 */
export async function accountForOthers(
  trx: Trx,
  tenant: TenantScope,
  settings: ResolvedSettings,
  {
    repositories,
    ...of
  }: { repositories: readonly HeldRepository[]; userId: string; host: GitHostKind; now: Date },
): Promise<GitAccount | undefined> {
  for (const { accountId, ...held } of repositories) {
    if (accountId === null || !isAtGitHost(held, of.host)) continue;
    const account = await getGitAccount(trx, tenant, accountId);
    if (account && !account.revokedAt && !needsReconnect(account, of.now)) return account;
  }
  return lastAccount(trx, tenant, settings, of);
}

export const invalidRequest = (path: string, message: string) =>
  new ApiError('validation_failed', 'the request is not valid', { details: { fields: [{ path, message }] } });

/** Checks all repositories that a new session wants. */
export async function chooseRepositories(
  call: Action,
  config: GitHostConfig,
  settings: ResolvedSettings,
  { repository, repositories }: Pick<CreateSession, 'repository' | 'repositories'>,
): Promise<NewSessionRepository[]> {
  if (repository && repositories) {
    throw invalidRequest('repositories', 'name the repositories with either `repository` or `repositories`');
  }
  if (!repositories)
    return repository ? [await chooseRepository(call, config, settings, repository, 'repository')] : [];
  const chosen: NewSessionRepository[] = [];
  for (const [index, wanted] of repositories.entries()) {
    const at = `repositories.${String(index)}`;
    const next = await chooseRepository(call, config, settings, wanted, at);
    if (chosen.some((one) => isSame(one, next))) throw invalidRequest(at, 'is in the list twice');
    chosen.push(next);
  }
  return chosen;
}

type Named = Pick<SessionRepository, 'host' | 'fullName'>;
export const isSame = (a: Named, b: Named) =>
  isAtGitHost(a, b.host) && isSameRepository(a.fullName, b.fullName);

/** Checks a repository that somebody adds to an open session. */
export async function chooseAnotherRepository(
  call: Action,
  config: GitHostConfig,
  settings: ResolvedSettings,
  held: readonly HeldRepository[],
  input: SessionRepositoryInput,
): Promise<NewSessionRepository> {
  if (held.length >= MAX_SESSION_REPOSITORIES) {
    const most = String(MAX_SESSION_REPOSITORIES);
    throw invalidRequest('', `a session has at most ${most} repositories`);
  }
  const chosen = await chooseRepository(call, config, settings, input);
  if (held.some((one) => isSame(one, chosen))) {
    throw invalidRequest(input.url === undefined ? 'fullName' : 'url', 'is in the session already');
  }
  return chosen;
}

const refOrNull = (ref: string | null) => GitRef.nullable().safeParse(ref).data ?? null;

/** What the machine is told about one repository. */
export async function turnRepository(
  trx: Trx,
  tenant: TenantScope,
  config: GitHostConfig,
  settings: ResolvedSettings,
  one: HeldRepository,
): Promise<TurnRepository> {
  const host = gitHostOf(config, one.host);
  const account = one.accountId === null ? undefined : await getGitAccount(trx, tenant, one.accountId);
  const { ref, fallbackRef } = refToClone(one);
  return {
    id: one.id,
    host: one.host,
    fullName: one.fullName,
    cloneUrl: host.cloneUrl(one.fullName),
    // The branch comes from the machine, where anything can be a name.
    ref: refOrNull(ref) ?? fallbackRef,
    fallbackRef,
    authenticated: one.usesAccount,
    author: commitAuthor(settings, account ? host.author({ ...account, id: account.hostUserId }) : null),
    workBranch: refOrNull(one.workBranch ?? null),
    baseBranch: refOrNull(one.baseBranch ?? null),
    agentPullRequests: true,
  };
}

/** What the machine is told about the repositories of a session. The runtime clones those that it has not. */
export async function turnRepositories(
  trx: Trx,
  tenant: TenantScope,
  config: GitHostConfig,
  settings: ResolvedSettings,
  { id: sessionId, ownerUserId: userId }: Pick<Session, 'id' | 'ownerUserId'>,
  now: Date,
): Promise<Pick<TurnStart, 'repository' | 'repositories' | 'gitHosts'>> {
  const held = await repositoriesOf(trx, tenant, sessionId);
  const repositories: TurnRepository[] = [];
  for (const one of held) repositories.push(await turnRepository(trx, tenant, config, settings, one));
  const gitHosts: TurnGitHost[] = [];
  if (settings['git.repositoryAccess'].value === 'account') {
    for (const kind of settings['git.enabledHosts'].value) {
      const of = { repositories: held, userId, host: kind, now };
      const account = await accountForOthers(trx, tenant, settings, of);
      if (!account || gitDenial(settings, { host: kind, auth: account.auth })) continue;
      const host = gitHostOf(config, kind);
      const author = commitAuthor(settings, host.author({ ...account, id: account.hostUserId }));
      gitHosts.push({ url: host.webUrl, author });
    }
  }
  const [first] = repositories;
  return {
    ...(first && { repository: first, repositories }),
    ...(gitHosts.length > 0 && { gitHosts }),
  };
}

const repositoriesOf = async (trx: Trx, tenant: TenantScope, sessionId: string): Promise<HeldRepository[]> =>
  (await getSessionRepositories(trx, tenant, [sessionId])).get(sessionId) ?? [];

/** A turn that ended while its machine cloned leaves nothing there. The next one starts over. */
export async function settleRepositories(trx: Trx, tenant: TenantScope, sessionId: string, now: Date) {
  for (const { id, status } of await repositoriesOf(trx, tenant, sessionId)) {
    if (status === 'cloning') await updateSessionRepository(trx, tenant, id, { status: 'pending', now });
  }
}

/**
 * Remembers what a machine says about a repository, and returns the event to show for it. Undefined for one
 * that somebody took out of the session meanwhile.
 */
export async function recordRepository(
  trx: Trx,
  binding: RuntimeBinding,
  /** Null: between turns. */
  turnId: string | null,
  event: RepositoryEvent,
  now: Date,
): Promise<StoredSessionEvent | undefined> {
  const { sessionId, generation } = binding;
  const load = async () => {
    const all = await repositoriesOf(trx, binding, sessionId);
    return event.repositoryId === undefined ? all[0] : all.find(({ id }) => id === event.repositoryId);
  };
  const before = await load();
  if (!before) return undefined;
  const update = (change: Omit<Parameters<typeof updateSessionRepository>[3], 'now'>) =>
    updateSessionRepository(trx, binding, before.id, { ...change, now });
  switch (event.type) {
    case 'repository.cloning':
      await update({ status: 'cloning', problem: null });
      break;
    case 'repository.clone_progress': {
      // It comes too late when somebody stopped the clone.
      if (before.status !== 'cloning') return undefined;
      const { phase, percent } = event;
      return { v: 1, type: 'repository.progress', turnId, repositoryId: before.id, phase, percent };
    }
    case 'repository.cloned': {
      const { branch, commit, baseBranch, directory } = event;
      await clearRepositoryChanges(trx, binding, before.id);
      await update({
        status: 'ready',
        problem: null,
        branch,
        commit,
        generation,
        baseBranch: baseBranch ?? null,
        ...(directory !== undefined && { directory }),
      });
      break;
    }
    case 'repository.clone_failed':
      await update({ status: 'failed', problem: event.problem });
      break;
    case 'repository.moved':
      await update({ branch: event.branch, commit: event.commit });
      break;
    case 'repository.changes':
      await setRepositoryChanges(trx, binding, before.id, { changes: event.changes, now });
      return {
        ...{ v: 1, type: 'repository.changes', turnId, repositoryId: before.id },
        counts: event.changes.counts,
      };
  }
  const changes = {
    'repository.cloning': 'cloning',
    'repository.cloned': 'cloned',
    'repository.clone_failed': 'failed',
    'repository.moved': 'moved',
  } as const;
  return {
    v: 1,
    type: 'repository.status',
    turnId,
    change: changes[event.type],
    // Without what only the platform knows.
    repository: SessionRepository.parse(await load()),
    replaced: before.generation !== null && before.generation !== generation,
    ...(event.type === 'repository.cloned' && {
      seconds: event.seconds,
      ...(event.missingRef !== null && { missingRef: event.missingRef }),
    }),
  };
}
