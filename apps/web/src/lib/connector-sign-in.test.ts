import { ConnectorSignInProblem } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/api-error.ts';
import { describeSignIn, SIGN_IN_PROBLEMS, SignInSearch, startProblem } from './connector-sign-in.ts';

describe('the end of a sign-in to a connector', () => {
  it('has words for every problem of the contract, and for no others', () => {
    expect(Object.keys(SIGN_IN_PROBLEMS).sort()).toEqual([...ConnectorSignInProblem.options].sort());
    const titles = Object.values(SIGN_IN_PROBLEMS).map(({ title }) => title);
    expect(new Set(titles).size).toBe(ConnectorSignInProblem.options.length);
  });

  it.each(ConnectorSignInProblem.options)('%s reads like a sentence and shows no code', (reason) => {
    const text = describeSignIn({ signIn: 'failed', reason });
    expect(text?.title).toMatch(/^[A-Z][^.]+[^.]$/);
    expect(text?.description).toMatch(/^[A-Z].+\.$/);
    expect(`${text?.title ?? ''} ${text?.description ?? ''}`).not.toMatch(/_/);
  });

  it('ignores what does not belong into the address, and still says that it failed', () => {
    expect(SignInSearch.parse({ signIn: 'failed', reason: '<b>' })).toEqual({ signIn: 'failed' });
    expect(SignInSearch.parse({ signIn: 'maybe' })).toEqual({});
    expect(describeSignIn({ signIn: 'failed' })).toBe(SIGN_IN_PROBLEMS.unexpected);
    expect(describeSignIn({ signIn: 'denied' })).toBe(SIGN_IN_PROBLEMS.access_denied);
    expect(describeSignIn({ signIn: 'success' })).toBeNull();
  });

  it('reads why a sign-in could not start', () => {
    const failed = (reason: unknown) => new ApiError('connector_sign_in_failed', 'no', 422, { reason });
    expect(startProblem(failed('client_required'))).toBe('client_required');
    expect(startProblem(failed('new'))).toBe('unexpected');
    expect(startProblem(new ApiError('forbidden', 'no', 403))).toBeNull();
  });
});
