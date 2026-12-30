import { GitHostError } from '@yoke/git-hosts';
import { ApiError } from './http/errors.ts';

/** What a problem at the host means for a request. */
export function apiErrorOf(error: unknown): unknown {
  if (!(error instanceof GitHostError)) return error;
  const { problem: reason, message, permissions } = error;
  const code =
    reason === 'token_refused' || reason === 'app_required' ? 'git_account_required' : 'git_host_failed';
  return new ApiError(code, message, {
    details: { reason, ...(permissions.length > 0 && { permissions: [...permissions] }) },
  });
}

/** Turns what the host refuses into an answer for the client. */
export const answered = async <T>(work: Promise<T>): Promise<T> => {
  try {
    return await work;
  } catch (error) {
    throw apiErrorOf(error);
  }
};
