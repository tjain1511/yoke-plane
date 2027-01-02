import { GITHUB_TOKEN_VARIABLES, type GithubTokenState, type SessionGithubToken } from '@yoke/contracts';
import {
  getMembershipRole,
  getSessionRepositories,
  type GitAccount,
  type TenantScope,
  type Trx,
  wantsGithubToken,
} from '@yoke/db';
import {
  can,
  type EffectiveSecrets,
  gitDenial,
  githubTokenDenial,
  type ResolvedSettings,
} from '@yoke/domain';
import { GitHostError } from '@yoke/git-hosts';
import type { GitAccounts } from './git-accounts.ts';
import { accountForOthers } from './git-repositories.ts';

/** Which account gives a session its `GITHUB_TOKEN`, or why none does. */
export interface GithubTokenPlan {
  state: GithubTokenState;
  /** Set when it is `given`. */
  account: GitAccount | null;
  /** The same for as long as the same token would be given. */
  key: string;
}

/**
 * The token is the person's own access, as it was given to the connection. It cannot be made narrower for what it
 * is for: a token for chosen repositories covers one owner only, and no packages of others (ADR 0057).
 */
export async function planGithubToken(
  trx: Trx,
  tenant: TenantScope,
  {
    session,
    settings,
    effective,
    now,
  }: {
    session: { id: string; ownerUserId: string };
    /** As they are now for the project and the owner of the session. */
    settings: ResolvedSettings;
    /** What the bindings of the session set. */
    effective: EffectiveSecrets | null;
    now: Date;
  },
): Promise<GithubTokenPlan> {
  const { id: sessionId, ownerUserId: userId } = session;
  const repositories = (await getSessionRepositories(trx, tenant, [sessionId])).get(sessionId) ?? [];
  const account =
    (await accountForOthers(trx, tenant, settings, { repositories, userId, host: 'github', now })) ?? null;
  const plan = (state: GithubTokenState): GithubTokenPlan => ({
    state,
    account,
    key: JSON.stringify([
      state,
      // Renewing a token changes when the sign-in ends, and ends the token before it.
      state === 'given' && account ? [account.id, account.secretId, account.expiresAt] : null,
    ]),
  });
  const role = await getMembershipRole(trx, { organizationId: tenant.organizationId, userId });
  if (account?.userId !== userId || role === undefined || !can(role, 'git_account.use')) {
    return { ...plan('no_account'), account: null };
  }
  // The variables mean the same to the programs that read them, so one of them alone would be a mix.
  if (GITHUB_TOKEN_VARIABLES.some((name) => effective?.environment.has(name))) return plan('own_variable');
  const denied = githubTokenDenial(settings);
  if (denied) return plan(denied.setting === 'git.machineToken' ? 'setting' : 'limited');
  if (gitDenial(settings, { host: 'github', auth: account.auth })) return plan('limited');
  if (!(await wantsGithubToken(trx, tenant, sessionId))) return plan('off');
  return plan('given');
}

export const githubTokenView = ({ state, account }: GithubTokenPlan): SessionGithubToken => ({
  state,
  account: account?.login ?? null,
  auth: account?.auth ?? null,
});

export type GithubTokenRead =
  | { ok: true; token: string; expiresAt: Date | null }
  /** `ended`: somebody has to connect the account again. Else it may work in a moment. */
  | { ok: false; ended: boolean; error: string };

/** Call it with no transaction open: the token may have to be renewed first. */
export async function readGithubToken(
  git: GitAccounts,
  tenant: TenantScope,
  account: GitAccount,
  sessionId: string,
): Promise<GithubTokenRead> {
  try {
    return { ok: true, ...(await git.token(tenant, account, { sessionId })) };
  } catch (error) {
    if (!(error instanceof GitHostError)) throw error;
    const ended = error.problem !== 'unreachable' && error.problem !== 'rate_limited';
    return { ok: false, ended, error: error.message };
  }
}

/** By variable. */
export const githubVariables = (token: string): Record<string, string> =>
  Object.fromEntries(GITHUB_TOKEN_VARIABLES.map((name) => [name, token]));
