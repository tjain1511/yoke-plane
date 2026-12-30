import type { CoolingReason } from '@yoke/contracts';
import { err, ok, type Result } from './result.ts';

/** An account of a pool, as it is when a session needs one. */
export interface PoolCandidate {
  id: string;
  revoked: boolean;
  coolingUntil: Date | null;
  activeSessions: number;
  lastAssignedAt: Date | null;
}

/** Why no account can be given out, and when one that rests comes back. */
export interface PoolExhausted {
  /** How many accounts are out, by reason. All zero for a pool without accounts. */
  revoked: number;
  cooling: number;
  busy: number;
  retryAt: Date | null;
}

export function accountStatus(
  account: PoolCandidate,
  limit: number,
  now: Date,
): 'ready' | 'busy' | 'cooling' | 'revoked' {
  if (account.revoked) return 'revoked';
  if (account.coolingUntil && account.coolingUntil > now) return 'cooling';
  return account.activeSessions >= limit ? 'busy' : 'ready';
}

/**
 * The account that was given out longest ago, among those that are ready. There is no way past an
 * exhausted pool: the caller refuses the session.
 */
export function selectAccount<Account extends PoolCandidate>(
  accounts: readonly Account[],
  limit: number,
  now: Date,
): Result<Account, PoolExhausted> {
  const out: PoolExhausted = { revoked: 0, cooling: 0, busy: 0, retryAt: null };
  const ready = accounts.filter((account) => {
    const status = accountStatus(account, limit, now);
    if (status === 'ready') return true;
    out[status]++;
    if (
      status === 'cooling' &&
      account.coolingUntil &&
      (!out.retryAt || account.coolingUntil < out.retryAt)
    ) {
      out.retryAt = account.coolingUntil;
    }
    return false;
  });
  const waitingSince = ({ lastAssignedAt }: PoolCandidate) => lastAssignedAt?.getTime() ?? 0;
  const [next] = ready.sort((a, b) => waitingSince(a) - waitingSince(b) || (a.id < b.id ? -1 : 1));
  return next ? ok(next) : err(out);
}

const FIRST_REST_SECONDS: Record<CoolingReason, number> = { rate_limit: 60, authentication: 300 };
const LONGEST_REST_SECONDS = 3_600;

/** How long an account rests after its nth failure in a row: doubling, up to an hour. */
export const coolingSeconds = (reason: CoolingReason, failures: number): number =>
  Math.min(FIRST_REST_SECONDS[reason] * 2 ** Math.min(failures - 1, 16), LONGEST_REST_SECONDS);

/** The clocks of vendors are not ours, and a request a moment too early is refused again. */
const RESET_MARGIN_SECONDS = 60;
/** No limit is longer than a month. A later time is a mistake, and must not take an account away. */
const LONGEST_RESET_SECONDS = 32 * 86_400;

/**
 * Until when an account rests after its nth failure in a row: until its limit resets, when that is known,
 * and otherwise for a while that grows.
 */
export function restUntil({
  reason,
  failures,
  resetsAt,
  now,
}: {
  reason: CoolingReason;
  failures: number;
  /** When the vendor says that the limit resets. */
  resetsAt: Date | null;
  now: Date;
}): Date {
  const after = (seconds: number, from = now) => new Date(from.getTime() + seconds * 1000);
  const known =
    reason === 'rate_limit' &&
    resetsAt !== null &&
    resetsAt > now &&
    resetsAt <= after(LONGEST_RESET_SECONDS);
  return known ? after(RESET_MARGIN_SECONDS, resetsAt) : after(coolingSeconds(reason, failures));
}

// What vendors and their CLIs say. Status codes count only next to the words that go with them,
// because an error can quote anything, such as a line number.
const AUTHENTICATION = [
  /\bauthentication[_ ]error\b/i,
  /\b(?:invalid|incorrect|expired|revoked)[_ -](?:x-)?api[_ -]?key\b/i,
  /\bapi key (?:not valid|is invalid|expired)\b/i,
  /\b401\b[^\n]{0,20}\bunauthori[sz]ed\b/i,
  /\bunauthori[sz]ed\b[^\n]{0,20}\b401\b/i,
];
const RATE_LIMIT = [
  /\brate[_ -]?limit(?:ed|s)?(?:[_ ](?:error|exceeded|reached))\b/i,
  /\b429\b[^\n]{0,20}\btoo many requests\b/i,
  /\btoo many requests\b[^\n]{0,20}\b429\b/i,
  /\binsufficient_quota\b/i,
  /\bRESOURCE_EXHAUSTED\b/,
  /\busage limit reached\b/i,
];

/**
 * Whether the error of a failed turn speaks of the account. Anything not recognised is null, so an
 * ordinary failure never takes an account out of a pool.
 */
export function classifyAccountFailure(error: string): CoolingReason | null {
  if (AUTHENTICATION.some((pattern) => pattern.test(error))) return 'authentication';
  return RATE_LIMIT.some((pattern) => pattern.test(error)) ? 'rate_limit' : null;
}
