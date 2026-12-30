import { SignInErrorReason } from '@yoke/contracts';
import { z } from 'zod';

/** Anything else in the address counts as unexpected; the page is reachable by hand. */
export const SignInError = z.object({ reason: SignInErrorReason.catch('unexpected') });

export interface SignInErrorText {
  title: string;
  description: string;
}

export const SIGN_IN_ERRORS: Record<SignInErrorReason, SignInErrorText> = {
  expired: {
    title: 'The sign-in took too long',
    description: 'It has to be finished within ten minutes and in the browser that started it.',
  },
  invalid_state: {
    title: 'The sign-in could not be confirmed',
    description:
      'The answer did not belong to a sign-in from this browser. An old link or tab can cause this.',
  },
  provider_refused: {
    title: 'The sign-in was not accepted',
    description: 'Your identity provider refused it, or it was cancelled.',
  },
  provider_unavailable: {
    title: 'The identity provider cannot be reached',
    description: 'Nothing is wrong with your account. Try again in a few minutes.',
  },
  account_disabled: {
    title: 'Your account is disabled',
    description: 'Ask an administrator of your organization to enable it again.',
  },
  email_taken: {
    title: 'Your email address belongs to another account',
    description: 'Sign in the way you did the first time, or ask an administrator for help.',
  },
  no_organization: {
    title: 'You are not in an organization yet',
    description: 'You are signed in, but there is nothing to open. Ask an administrator to add you.',
  },
  unexpected: {
    title: 'The sign-in did not work',
    description: 'Something went wrong on our side. Try again in a moment.',
  },
};
