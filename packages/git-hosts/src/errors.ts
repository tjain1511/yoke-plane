import { OutboundError } from '@yoke/config/outbound';
import type { GitProblem } from '@yoke/contracts';
import { OAuthError, type OAuthFailure } from '@yoke/oauth';

/** The message is for people and the log. It never contains anything that a host sent. */
export class GitHostError extends Error {
  override readonly name = 'GitHostError';
  readonly problem: GitProblem;
  constructor(problem: GitProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

const PROBLEMS: Record<OAuthFailure, GitProblem> = {
  not_supported: 'unexpected',
  unreachable: 'unreachable',
  issuer_mismatch: 'unexpected',
  access_denied: 'access_denied',
  client_refused: 'app_refused',
  refused: 'token_refused',
};

/** Whatever went wrong between this process and a host. Anything else is thrown again. */
export function toGitHostError(error: unknown, host: string): GitHostError {
  if (error instanceof GitHostError) return error;
  if (error instanceof OAuthError) return new GitHostError(PROBLEMS[error.failure], error.message);
  if (error instanceof OutboundError) {
    return new GitHostError('unreachable', `${host} did not answer: ${error.message}`);
  }
  throw error;
}
