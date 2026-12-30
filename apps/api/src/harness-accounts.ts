import type { CreateSession, HarnessAccountMode, HarnessKind } from '@yoke/contracts';
import {
  assignPoolAccount,
  getHarnessAccount,
  type HarnessAccount,
  listAccountPools,
  listHarnessAccounts,
  type TenantContext,
  type TenantScope,
  type Trx,
} from '@yoke/db';
import { loginVariables, secretEnvFor } from '@yoke/harness-adapters';
import { type SecretStore, SecretUnavailableError } from '@yoke/secrets';
import type { ApiConfig } from './config.ts';
import { ApiError, notFound } from './http/errors.ts';
import { type Action, requirePermission } from './http/tenant.ts';

type LoginConfig = Pick<ApiConfig, 'YOKE_ALLOW_STORED_SUBSCRIPTIONS' | 'YOKE_DEV_TURN_ENV'>;

export const SUBSCRIPTIONS_OFF = 'stored subscriptions are turned off here; use an API key instead';

/** Why a mode is not allowed, or null. `config` has the organization's settings in it. */
export const modeProblem = (config: LoginConfig, mode: HarnessAccountMode): string | null =>
  mode === 'subscription_stored' && !config.YOKE_ALLOW_STORED_SUBSCRIPTIONS ? SUBSCRIPTIONS_OFF : null;

/** The fake harness needs none, and a developer may put a login into `YOKE_DEV_TURN_ENV`. */
export const requiresAccount = (config: LoginConfig, harness: HarnessKind): boolean =>
  harness !== 'fake' &&
  !loginVariables(harness).some((variable) => config.YOKE_DEV_TURN_ENV?.[variable] !== undefined);

/** The accounts the caller could use now, in order of preference: their own, then shared ones. */
export const listUsableAccounts = async (
  trx: Trx,
  ctx: TenantContext,
  config: LoginConfig,
): Promise<HarnessAccount[]> =>
  (await listHarnessAccounts(trx, ctx)).filter(({ mode }) => modeProblem(config, mode) === null);

/** The account a new session of the caller will use. Null when the harness needs none. */
export async function chooseAccount(
  { trx, ctx, now }: Action,
  config: LoginConfig,
  input: Pick<CreateSession, 'harness' | 'harnessAccountId' | 'harnessAccountPoolId'>,
): Promise<Pick<HarnessAccount, 'id'> | null> {
  const { harness, harnessAccountId, harnessAccountPoolId } = input;
  if (harnessAccountId !== undefined || harnessAccountPoolId !== undefined) {
    requirePermission({ ctx }, 'harness_account.use');
  }
  if (harnessAccountPoolId !== undefined) {
    if (harnessAccountId !== undefined) {
      throw new ApiError('validation_failed', 'name an account or a pool, not both');
    }
    return { id: await nextPoolAccount({ trx, ctx, now }, harness, harnessAccountPoolId) };
  }
  if (harnessAccountId === undefined) {
    const usable = await listUsableAccounts(trx, ctx, config);
    const account = usable.find(
      // Nobody is there when a webhook acts, so it does not reach for its owner's own login.
      (candidate) =>
        candidate.harness === harness && (candidate.ownerUserId === null || ctx.via?.kind !== 'webhook'),
    );
    if (account) return account;
    if (!requiresAccount(config, harness)) return null;
    throw new ApiError(
      'harness_account_required',
      `add an account for the ${harness} harness first, or ask an admin to add one for the organization`,
      { details: { harness } },
    );
  }
  const account = (await listHarnessAccounts(trx, ctx)).find(({ id }) => id === harnessAccountId);
  if (!account) throw notFound('harness account');
  if (account.harness !== harness) {
    throw new ApiError('validation_failed', `the account is for the ${account.harness} harness`);
  }
  const problem = modeProblem(config, account.mode);
  if (problem !== null) throw new ApiError('auth_mode_not_allowed', problem);
  return account;
}

/** The next account of a pool. When it has none to give, that is the answer: no other is tried. */
async function nextPoolAccount(
  { trx, ctx, now }: Action,
  harness: HarnessKind,
  poolId: string,
): Promise<string> {
  const [pool] = await listAccountPools(trx, ctx, { id: poolId });
  if (!pool) throw notFound('account pool');
  if (pool.harness !== harness) {
    throw new ApiError('validation_failed', `the pool is for the ${pool.harness} harness`);
  }
  const assigned = await assignPoolAccount(trx, ctx, { pool, now });
  if (assigned.ok) return assigned.value;
  const { retryAt, ...out } = assigned.error;
  throw new ApiError(
    'account_pool_exhausted',
    `no account of the pool "${pool.name}" can take a session now`,
    {
      details: {
        poolId,
        ...out,
        ...(retryAt && { retryAfterSeconds: Math.ceil((retryAt.getTime() - now.getTime()) / 1000) }),
      },
    },
  );
}

export type TurnLogin =
  | {
      ok: true;
      secretEnv: Record<string, string>;
      /** Null when no account is behind it. */
      account: Pick<HarnessAccount, 'id' | 'mode'> | null;
    }
  | { ok: false; error: string };

/**
 * The login for one turn, read now, so that a rotated or removed account counts from the next turn.
 * The error is for the user: it becomes the turn's.
 */
export async function loginForTurn(
  trx: Trx,
  tenant: TenantScope,
  { config, secrets }: { config: LoginConfig; secrets: SecretStore },
  session: {
    id: string;
    ownerUserId: string;
    harness: HarnessKind;
    harnessAccountId?: string | null | undefined;
  },
  turnId: string,
): Promise<TurnLogin> {
  const { harness, harnessAccountId: accountId } = session;
  const development = config.YOKE_DEV_TURN_ENV ?? {};
  if (accountId === null || accountId === undefined) {
    return requiresAccount(config, harness)
      ? { ok: false, error: `This session has no account for the ${harness} harness. ${START_ANOTHER}` }
      : { ok: true, secretEnv: development, account: null };
  }
  const account = await getHarnessAccount(trx, tenant, accountId);
  const own = account && (account.ownerUserId === null || account.ownerUserId === session.ownerUserId);
  if (!account || !own || account.revokedAt) {
    const name = account && own ? ` "${account.label}"` : '';
    return {
      ok: false,
      error: `The ${harness} account${name} of this session was removed. ${START_ANOTHER}`,
    };
  }
  const problem = modeProblem(config, account.mode);
  if (problem !== null)
    return { ok: false, error: `The account "${account.label}" cannot be used: ${problem}.` };
  try {
    const use = { purpose: 'turn', context: { sessionId: session.id, turnId, harnessAccountId: account.id } };
    const credential = await secrets.resolve(trx, tenant, account.secretId, use);
    // A second login of the same harness would leave it to the CLI which one it uses.
    const logins = loginVariables(harness);
    const others = Object.entries(development).filter(([variable]) => !logins.includes(variable));
    return {
      ok: true,
      account: { id: account.id, mode: account.mode },
      secretEnv: { ...Object.fromEntries(others), ...secretEnvFor(harness, account.mode, credential) },
    };
  } catch (error) {
    if (!(error instanceof SecretUnavailableError)) throw error;
    return {
      ok: false,
      error: `The credential of the account "${account.label}" cannot be read. Replace it and try again.`,
    };
  }
}

const START_ANOTHER = 'Start a new session with another account.';
