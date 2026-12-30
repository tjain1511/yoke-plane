import type { AwsSignInStatus } from '@yoke/contracts';

/** What AWS says when it is asked whether a person has finished signing in. */
export type AwsSignInAnswer =
  | { type: 'waiting' }
  /** It was asked too often. */
  | { type: 'slow_down' }
  | { type: 'signed_in' }
  | { type: 'refused'; problem: string };

export interface PendingAwsSignIn {
  pollSeconds: number;
  codeExpiresAt: Date;
}
export interface AwsSignInChange {
  status: AwsSignInStatus;
  pollSeconds: number;
  problem: string | null;
}

/** What RFC 8628 adds to the interval when a server asks for more time. */
const SLOWER_SECONDS = 5;

export function afterAwsAnswer(
  { pollSeconds, codeExpiresAt }: PendingAwsSignIn,
  answer: AwsSignInAnswer,
  now: Date,
): AwsSignInChange {
  if (answer.type === 'signed_in') return { status: 'signed_in', pollSeconds, problem: null };
  if (answer.type === 'refused') return { status: 'ended', pollSeconds, problem: answer.problem };
  if (codeExpiresAt <= now) {
    return { status: 'ended', pollSeconds, problem: 'nobody confirmed the code in time' };
  }
  const slower = answer.type === 'slow_down' ? SLOWER_SECONDS : 0;
  return { status: 'pending', pollSeconds: pollSeconds + slower, problem: null };
}

/** How long before its end a token is replaced, so that nothing begins with one that is about to end. */
const REFRESH_AHEAD_MS = 5 * 60_000;
export const awsTokenIsDue = (expiresAt: Date, now: Date): boolean =>
  expiresAt.getTime() - now.getTime() <= REFRESH_AHEAD_MS;
