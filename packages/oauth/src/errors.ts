import { OutboundError } from '@yoke/config/outbound';
import * as oauth from 'oauth4webapi';

/**
 * - `not_supported`: the connector or its authorization server lacks something that this needs.
 * - `unreachable`: no usable answer, so trying again later may help.
 * - `issuer_mismatch`: somebody else answered than the server that was asked.
 * - `access_denied`: the person said no.
 * - `client_refused`: the server does not accept the platform's client ID or secret.
 * - `refused`: it does not accept the code or the refresh token.
 */
export type OAuthFailure =
  'not_supported' | 'unreachable' | 'issuer_mismatch' | 'access_denied' | 'client_refused' | 'refused';

/** The message is for people and the log. It never contains anything that a server sent. */
export class OAuthError extends Error {
  override readonly name = 'OAuthError';
  readonly failure: OAuthFailure;
  constructor(failure: OAuthFailure, message: string) {
    super(message);
    this.failure = failure;
  }
}

/** The errors with which a server refuses the client, and not what it was asked for. */
const CLIENT_ERRORS = new Set(['invalid_client', 'unauthorized_client']);
/** Those that say nothing about the grant. */
const PASSING_ERRORS = new Set(['temporarily_unavailable', 'server_error', 'slow_down']);

/** Reads a failed exchange with `server`, which is how the message calls it. */
export function toOAuthError(error: unknown, server = 'the sign-in server'): OAuthError {
  if (error instanceof OAuthError) return error;
  if (error instanceof OutboundError) {
    return new OAuthError('unreachable', `${server} did not answer: ${error.message}`);
  }
  if (error instanceof oauth.ResponseBodyError) {
    // Any other word than those of the specification would be the server's own text.
    if (CLIENT_ERRORS.has(error.error)) return clientRefused(server);
    if (error.status < 500 && error.status !== 429 && !PASSING_ERRORS.has(error.error)) {
      return new OAuthError('refused', `${server} refused the request`);
    }
    return new OAuthError('unreachable', `${server} answered with status ${String(error.status)}`);
  }
  if (error instanceof oauth.WWWAuthenticateChallengeError) return clientRefused(server);
  if (error instanceof oauth.OperationProcessingError) {
    return new OAuthError('unreachable', `${server} sent an answer that cannot be used`);
  }
  throw error;
}

/**
 * Whether the server did not believe the client's credentials, which it checks before it looks at the code or
 * the token (RFC 6749, 4.1.3 and 5.2). `unauthorized_client` is another thing: it knows the client by then.
 */
export const isInvalidClient = (error: unknown): boolean =>
  (error instanceof oauth.ResponseBodyError && error.error === 'invalid_client') ||
  error instanceof oauth.WWWAuthenticateChallengeError;

export const isInvalidGrant = (error: unknown): boolean =>
  error instanceof oauth.ResponseBodyError && error.error === 'invalid_grant';

const clientRefused = (server: string) =>
  new OAuthError('client_refused', `${server} does not accept the client ID or secret`);
