import {
  ConnectorSignInProblem,
  ConnectorSignInResult,
  type ConnectorSignInResult as SignInResult,
} from '@yoke/contracts';
import { z } from 'zod';
import { hasCode } from '../api/api-error.ts';

export interface SignInProblemText {
  /** A few words, usable as a title. */
  title: string;
  /** What it means and what somebody can do about it. */
  description: string;
}

/** Why a sign-in to a connector could not start or did not end well. */
export const SIGN_IN_PROBLEMS: Record<ConnectorSignInProblem, SignInProblemText> = {
  access_denied: {
    title: 'You did not allow the access',
    description: 'The sign-in was cancelled at the server, so nothing was stored. You can start it again.',
  },
  expired: {
    title: 'The sign-in is no longer valid',
    description: 'It has to be finished within ten minutes, and works once. Start it again.',
  },
  wrong_user: {
    title: 'The sign-in belongs to another person',
    description:
      'It has to end in the browser and with the account of this product that started it, so that nobody is connected to somebody else’s account.',
  },
  not_allowed: {
    title: 'You cannot sign in to this connector any more',
    description:
      'The connector, its settings or your role changed in the meantime. Reload the page to see what applies now.',
  },
  not_supported: {
    title: 'The server cannot be used for signing in',
    description:
      'The connector or its server lacks something that a safe sign-in needs. Whoever runs that server has to add it.',
  },
  client_required: {
    title: 'A client ID is needed first',
    description:
      'The server does not let this product register itself. Whoever manages the connector has to enter a client ID.',
  },
  client_refused: {
    title: 'The server does not accept the client',
    description:
      'Its client ID or secret is wrong or has ended. Whoever manages the connector can change it.',
  },
  issuer_mismatch: {
    title: 'Another server answered than expected',
    description:
      'For safety the sign-in was stopped. If the connector moved to another server, its client has to be entered again.',
  },
  refused: {
    title: 'The server refused the sign-in',
    description: 'It did not accept the answer that your browser brought back. Start again.',
  },
  unreachable: {
    title: 'The server did not answer',
    description: 'Nothing was stored. Try again in a few minutes.',
  },
  unexpected: {
    title: 'The sign-in did not work',
    description: 'Something went wrong on our side. Try again in a moment.',
  },
};

/** How the browser comes back from a sign-in. Anything else in the address is ignored. */
export const SignInSearch = z.object({
  signIn: ConnectorSignInResult.shape.signIn.optional().catch(undefined),
  reason: ConnectorSignInProblem.optional().catch(undefined),
});
export type SignInSearch = z.infer<typeof SignInSearch>;

export const signInResult = ({ signIn, reason }: SignInSearch): SignInResult | null =>
  signIn === undefined ? null : { signIn, reason };

/** Null after a success. */
export function describeSignIn({ signIn, reason }: SignInResult): SignInProblemText | null {
  if (signIn === 'success') return null;
  return SIGN_IN_PROBLEMS[reason ?? (signIn === 'denied' ? 'access_denied' : 'unexpected')];
}

/** The reason in the answer of the API when a sign-in could not even start. */
export function startProblem(error: unknown): ConnectorSignInProblem | null {
  if (!hasCode(error, 'connector_sign_in_failed')) return null;
  return ConnectorSignInProblem.catch('unexpected').parse(error.details['reason']);
}
