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
    description: 'Make one as the steps above say, and paste the whole text of it.',
  },
  no_access: {
    title: 'Not found',
    description: 'The repository does not exist, or this account may not read it.',
  },
  permission_missing: {
    title: 'The token lacks a permission',
    description:
      'The account reaches the repository, but its token may not do this. Change the token at the git host, or replace it under “Git accounts”.',
  },
  address_unknown: {
    title: 'This is not a repository',
    description: 'Use owner/name, or any address of the repository at its git host.',
  },
  sso_required: {
    title: 'The token is not authorized for this organization',
    description:
      'The organization uses single sign-on. Open the list of your tokens at the git host, choose “Configure SSO” at this one, and authorize it for the organization.',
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

/** As the page of the token at the host calls them. */
export const permissionList = (permissions: readonly string[]) =>
  permissions.map((permission) => `“${permission}”`).join(' and ');

/** The reason in the answer of the API when a git host is involved. */
export function gitProblem(error: unknown): SignInProblemText | null {
  if (!hasCode(error, 'git_account_required') && !hasCode(error, 'git_host_failed')) return null;
  const reason = GitProblem.safeParse(error.details['reason']);
  if (!reason.success) return null;
  const text = GIT_PROBLEMS[reason.data];
  const permissions = z.array(z.string()).safeParse(error.details['permissions']);
  if (!permissions.success || permissions.data.length === 0) return text;
  return { ...text, description: `It needs ${permissionList(permissions.data)}. ${text.description}` };
}
