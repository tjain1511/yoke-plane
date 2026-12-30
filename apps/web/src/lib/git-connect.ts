import { GitConnectResult, GitProblem, type GitConnectResult as ConnectResult } from '@yoke/contracts';
import { z } from 'zod';
import { hasCode } from '../api/api-error.ts';
import type { SignInProblemText } from './connector-sign-in.ts';

/** Why a git account could not be connected or used. */
export const GIT_PROBLEMS: Record<GitProblem, SignInProblemText> = {
  access_denied: {
    title: 'You did not allow the access',
    description: 'It was cancelled at the git host, so nothing was stored. You can start again.',
  },
  expired: {
    title: 'This took too long',
    description: 'It has to be finished within ten minutes, and works once. Start again.',
  },
  wrong_user: {
    title: 'This belongs to another person',
    description:
      'It has to end in the browser and with the account of this product that started it, so that nobody is connected to somebody else’s git account.',
  },
  not_allowed: {
    title: 'You cannot connect this any more',
    description: 'The settings or your role changed in the meantime.',
  },
  app_required: {
    title: 'There is no App yet',
    description: 'An administrator has to enter one first. You may be able to use an access token instead.',
  },
  app_refused: {
    title: 'The git host does not accept the App',
    description: 'Its client ID or secret is wrong or has ended. An administrator can change it.',
  },
  token_refused: {
    title: 'The git host does not accept this any more',
    description: 'It has expired or was taken back. Connect the account again.',
  },
  token_kind: {
    title: 'This is not the right kind of token',
    description:
      'Tokens of other kinds reach more than they have to, or nothing at all. Make one as the steps above say.',
  },
  no_access: {
    title: 'Not found',
    description: 'The repository does not exist, or this account may not read it.',
  },
  rate_limited: {
    title: 'The git host was asked too often',
    description: 'Try again in a few minutes.',
  },
  unreachable: {
    title: 'The git host did not answer',
    description: 'Try again in a few minutes.',
  },
  pull_request_refused: {
    title: 'The git host did not open it',
    description: 'It may not allow it from this branch, or the account may lack the right to it.',
  },
  unexpected: {
    title: 'This did not work',
    description: 'Something went wrong on our side. Try again in a moment.',
  },
};

/** How the browser comes back from connecting. Anything else in the address is ignored. */
export const GitConnectSearch = z.object({
  connect: GitConnectResult.shape.connect.optional().catch(undefined),
  reason: GitProblem.optional().catch(undefined),
});
export type GitConnectSearch = z.infer<typeof GitConnectSearch>;

export const connectResult = ({ connect, reason }: GitConnectSearch): ConnectResult | null =>
  connect === undefined ? null : { connect, reason };

/** Null after a success. */
export function describeConnect({ connect, reason }: ConnectResult): SignInProblemText | null {
  if (connect === 'success') return null;
  return GIT_PROBLEMS[reason ?? (connect === 'denied' ? 'access_denied' : 'unexpected')];
}

/** The reason in the answer of the API when a git host is involved. */
export function gitProblem(error: unknown): SignInProblemText | null {
  if (!hasCode(error, 'git_account_required') && !hasCode(error, 'git_host_failed')) return null;
  const reason = GitProblem.safeParse(error.details['reason']);
  return reason.success ? GIT_PROBLEMS[reason.data] : null;
}
