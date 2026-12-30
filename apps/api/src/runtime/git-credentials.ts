import {
  type GitCloneProblem,
  type GitCredentialsResult,
  GitHostKind,
  type GitProblem,
  type RuntimeFrame,
} from '@yoke/contracts';
import {
  appendAudit,
  getGitAccount,
  getMachine,
  getMembershipRole,
  getSession,
  getSessionRepositories,
  type GitAccount,
  type RuntimeBinding,
  type Trx,
  withTenant,
} from '@yoke/db';
import { can, gitDenial, isLiveMachine, isSameRepository } from '@yoke/domain';
import { GitHostError } from '@yoke/git-hosts';
import { gitHostOf } from '../git-hosts.ts';
import { accountForOthers, needsReconnect } from '../git-repositories.ts';
import { loadSettings } from '../settings.ts';
import type { RuntimeDeps } from './connection.ts';

type Asked = Pick<
  Extract<RuntimeFrame, { type: 'git.credentials.request' }>,
  'protocol' | 'host' | 'path' | 'fresh'
>;
type Refusal = Extract<GitCredentialsResult['result'], { ok: false }>;

const refuse = (problem: GitCloneProblem, error: string): Refusal => ({ ok: false, problem, error });

/** What a problem with the host means for somebody who waits for git. */
const PROBLEMS: Partial<Record<GitProblem, GitCloneProblem>> = {
  token_refused: 'account_unavailable',
  app_required: 'account_unavailable',
  app_refused: 'account_unavailable',
  no_access: 'no_access',
  permission_missing: 'no_access',
  sso_required: 'no_access',
  unreachable: 'unreachable',
  rate_limited: 'unreachable',
};

/**
 * What git on a session's machine gets when it wants to reach a repository of the session, and no other
 * unless the setting `git.repositoryAccess` gives the session everything that the account reaches.
 * Everything that allows it is looked up anew each time: the session and its machine, the account and
 * its owner, and the settings. So a disconnected account or a removed member count from the next request.
 */
export async function answerGitCredentialsRequest(
  deps: Pick<RuntimeDeps, 'db' | 'clock' | 'config' | 'git'>,
  binding: RuntimeBinding,
  asked: Asked,
): Promise<GitCredentialsResult['result']> {
  const { db, clock, git } = deps;
  const allowed = await withTenant(db, binding, (trx) => check(trx, deps, binding, asked));
  if ('ok' in allowed) return allowed;
  const { account, fullName, chosen } = allowed;
  const { sessionId, generation } = binding;
  try {
    const { credential, minted } = await git.credential(binding, account, {
      sessionId,
      fullName,
      fresh: asked.fresh,
    });
    const { username, password, expiresAt } = credential;
    if (minted) {
      await withTenant(db, binding, (trx) =>
        appendAudit(trx, binding, {
          at: clock.now(),
          actorUserId: account.userId,
          actorKind: 'runtime',
          action: 'git_credential.issue',
          targetType: 'git_account',
          targetId: account.id,
          outcome: 'ok',
          detail: {
            sessionId,
            generation,
            repository: `${account.host}/${fullName}`,
            auth: account.auth,
            // Else the setting `git.repositoryAccess` gave it.
            chosen,
            expiresAt: expiresAt?.toISOString() ?? null,
          },
        }),
      );
    }
    return { ok: true, username, password, expiresAt: expiresAt?.toISOString() ?? null };
  } catch (error) {
    if (!(error instanceof GitHostError)) throw error;
    return refuse(PROBLEMS[error.problem] ?? 'failed', error.message);
  }
}

async function check(
  trx: Trx,
  { config, clock }: Pick<RuntimeDeps, 'config' | 'clock'>,
  binding: RuntimeBinding,
  { protocol, host, path }: Asked,
): Promise<Refusal | { account: GitAccount; fullName: string; chosen: boolean }> {
  const session = await getSession(trx, binding, binding.sessionId);
  const machine = await getMachine(trx, binding, binding.machineId);
  if (
    session?.status !== 'open' ||
    !machine ||
    !isLiveMachine(machine.status) ||
    machine.status === 'destroying'
  ) {
    return refuse('not_allowed', 'the session is over');
  }
  const isAsked = (kind: GitHostKind) => gitHostOf(config, kind).isAt(protocol, host);
  const repositories = (await getSessionRepositories(trx, binding, [session.id])).get(session.id) ?? [];
  const held = repositories.find((one) => isAsked(one.host) && isSameRepository(path, one.fullName));
  const { ownerUserId, projectId } = session;
  const settings = await loadSettings(trx, binding, config, { projectId, userId: ownerUserId });
  const now = clock.now();
  const kind = GitHostKind.options.find(isAsked);
  let account;
  let fullName;
  if (held?.usesAccount) {
    ({ fullName } = held);
    account = held.accountId === null ? undefined : await getGitAccount(trx, binding, held.accountId);
    if (!account || account.revokedAt) {
      return refuse('account_unavailable', 'the git account of this session was disconnected');
    }
  } else if (kind !== undefined && settings['git.repositoryAccess'].value === 'account') {
    fullName = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    if (!gitHostOf(config, kind).isRepositoryName(fullName)) {
      return refuse('not_allowed', 'this is not the address of a repository');
    }
    const of = { repositories, userId: ownerUserId, host: kind, now };
    account = await accountForOthers(trx, binding, settings, of);
    if (!account) return refuse('account_unavailable', 'the owner of the session has no git account there');
  } else {
    const names = repositories.filter(({ usesAccount }) => usesAccount).map((one) => one.fullName);
    if (names.length === 0) return refuse('not_allowed', 'the session uses no git account');
    return refuse('not_allowed', `this session may only sign in for ${names.join(', ')}`);
  }
  if (needsReconnect(account, now)) {
    return refuse('account_unavailable', 'the git account of this session has to be connected again');
  }
  const role = await getMembershipRole(trx, { organizationId: binding.organizationId, userId: ownerUserId });
  if (account.userId !== ownerUserId || role === undefined || !can(role, 'git_account.use')) {
    return refuse('not_allowed', 'the owner of the session may not use this git account');
  }
  const denied = gitDenial(settings, { host: account.host, auth: account.auth, fullName });
  if (denied) return refuse('not_allowed', `the setting ${denied.setting} does not allow this repository`);
  return { account, fullName, chosen: held?.usesAccount === true };
}
