import type { AccountPoolView, PooledAccount } from '@yoke/contracts';
import { z } from 'zod';
import type { ApiError } from '../../api/api-error.ts';

export const canTakeSession = ({ accounts }: Pick<AccountPoolView, 'accounts'>): boolean =>
  accounts.some(({ status }) => status === 'ready');

export const accountCount = (count: number) => `${String(count)} ${count === 1 ? 'account' : 'accounts'}`;

export const sessionsInUse = (
  { activeSessions }: Pick<PooledAccount, 'activeSessions'>,
  limit: number,
): string => `${String(activeSessions)} of ${String(limit)}`;

const Exhausted = z.object({
  revoked: z.number(),
  cooling: z.number(),
  busy: z.number(),
  retryAfterSeconds: z.number().optional(),
});

/** Why a pool gave no account, and what somebody can do about it. For `account_pool_exhausted`. */
export function explainExhausted(error: ApiError): string {
  const parsed = Exhausted.safeParse(error.details);
  const advice = 'Another account is never used on its own; you can choose one here.';
  if (!parsed.success) return `No account of this pool can take a session now. ${advice}`;
  const { revoked, cooling, busy, retryAfterSeconds } = parsed.data;
  if (revoked + cooling + busy === 0) return `This pool has no accounts. ${advice}`;
  const reasons = [
    busy > 0 && `${String(busy)} at the limit of sessions`,
    cooling > 0 && `${String(cooling)} resting after an error of the vendor`,
    revoked > 0 && `${String(revoked)} removed`,
  ].filter(Boolean);
  const minutes = retryAfterSeconds === undefined ? null : Math.max(1, Math.ceil(retryAfterSeconds / 60));
  const again =
    minutes === null
      ? 'Try again when one of its sessions has ended.'
      : `The next one is back in about ${String(minutes)} ${minutes === 1 ? 'minute' : 'minutes'}.`;
  return `No account of this pool can take a session now: ${reasons.join(', ')}. ${
    busy === 0 && minutes === null ? '' : `${again} `
  }${advice}`;
}

// One list offers accounts and pools, so a choice says which of them it is.
const POOL = 'pool:';
export const poolChoice = (poolId: string): string => `${POOL}${poolId}`;
/** The two fields of the API that a choice stands for. Empty: neither. */
export const chosenAccount = (
  choice: string,
): { harnessAccountId: string } | { harnessAccountPoolId: string } | Record<string, never> => {
  if (choice === '') return {};
  return choice.startsWith(POOL)
    ? { harnessAccountPoolId: choice.slice(POOL.length) }
    : { harnessAccountId: choice };
};
