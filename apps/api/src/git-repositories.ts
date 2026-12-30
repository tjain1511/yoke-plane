import {
  type GitAccountAuth,
  type GitHostKind,
  GitRef,
  isAtGitHost,
  type RepositoryEvent,
  type SessionRepositoryInput,
  SessionRepository,
  type StoredSessionEvent,
  type TurnRepository,
} from '@yoke/contracts';
import {
  getGitAccount,
  getSessionRepositories,
  type GitAccount,
  listGitAccounts,
  type NewSessionRepository,
  type RuntimeBinding,
  setRepositoryChanges,
  type TenantScope,
  type Trx,
  updateSessionRepository,
  clearRepositoryChanges,
} from '@yoke/db';
import { commitAuthor, gitDenial, refToClone, type ResolvedSettings } from '@yoke/domain';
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
): Promise<NewSessionRepository> {
  const host = gitHostOf(config, kind);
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
  const accounts = await listGitAccounts(trx, ctx, { userId: ctx.userId });
  const usable = accounts.filter((account) => isAtGitHost(account, kind) && !needsReconnect(account, now));
  // One that the settings do not allow is taken only to say so.
  const account = usable.find(({ auth }) => !gitDenial(settings, { host: kind, auth })) ?? usable[0];
  if (!account) {
    throw new ApiError('git_account_required', `connect a ${host.name} account to use its repositories`);
  }
  return chosen(fullName, account);
}

const invalid = (path: string, message: string) =>
  new ApiError('validation_failed', 'the request is not valid', {
    details: { fields: [{ path: `repository.${path}`, message }] },
  });

const refOrNull = (ref: string | null) => GitRef.nullable().safeParse(ref).data ?? null;

/** What the machine is told about the repository of a session. The runtime clones it when it has none. */
export async function turnRepository(
  trx: Trx,
  tenant: TenantScope,
  config: GitHostConfig,
  settings: ResolvedSettings,
  sessionId: string,
): Promise<TurnRepository | undefined> {
  const held = (await getSessionRepositories(trx, tenant, [sessionId])).get(sessionId);
  if (!held) return undefined;
  const host = gitHostOf(config, held.host);
  const account = held.accountId === null ? undefined : await getGitAccount(trx, tenant, held.accountId);
  const { ref, fallbackRef } = refToClone(held);
  return {
    host: held.host,
    fullName: held.fullName,
    cloneUrl: host.cloneUrl(held.fullName),
    // The branch comes from the machine, where anything can be a name.
    ref: refOrNull(ref) ?? fallbackRef,
    fallbackRef,
    authenticated: held.usesAccount,
    author: commitAuthor(settings, account ? host.author({ ...account, id: account.hostUserId }) : null),
    workBranch: refOrNull(held.workBranch ?? null),
    baseBranch: refOrNull(held.baseBranch ?? null),
    agentPullRequests: true,
  };
}

/** A turn that ended while its machine cloned leaves nothing there. The next one starts over. */
export async function settleRepository(trx: Trx, tenant: TenantScope, sessionId: string, now: Date) {
  const held = (await getSessionRepositories(trx, tenant, [sessionId])).get(sessionId);
  if (held?.status === 'cloning')
    await updateSessionRepository(trx, tenant, sessionId, { status: 'pending', now });
}

/** Remembers what a machine says about the repository, and returns the event to show for it. */
export async function recordRepository(
  trx: Trx,
  binding: RuntimeBinding,
  turnId: string,
  event: RepositoryEvent,
  now: Date,
): Promise<StoredSessionEvent> {
  const { sessionId, generation } = binding;
  const load = async () => {
    const held = (await getSessionRepositories(trx, binding, [sessionId])).get(sessionId);
    if (!held) throw new Error('a machine spoke of a repository that its session does not have');
    return held;
  };
  const before = await load();
  const update = (change: Omit<Parameters<typeof updateSessionRepository>[3], 'now'>) =>
    updateSessionRepository(trx, binding, sessionId, { ...change, now });
  switch (event.type) {
    case 'repository.cloning':
      await update({ status: 'cloning', problem: null });
      break;
    case 'repository.cloned': {
      const { branch, commit, baseBranch } = event;
      await clearRepositoryChanges(trx, binding, sessionId);
      await update({
        status: 'ready',
        problem: null,
        branch,
        commit,
        generation,
        baseBranch: baseBranch ?? null,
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
      await setRepositoryChanges(trx, binding, sessionId, { changes: event.changes, now });
      return { v: 1, type: 'repository.changes', turnId, counts: event.changes.counts };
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
