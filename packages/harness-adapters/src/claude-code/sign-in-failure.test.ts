import { describe, expect, it } from 'vitest';
import { finishFailure, startFailure } from './sign-in-failure.ts';

/** As Claude Code 2.1.358 wrote it, with stand-ins for the servers. */
const said = (why: string) =>
  `Starting authentication for "s"…\r\n\u001b[31mCouldn't complete authentication for "s": ${why}\u001b[39m`;
const start = (why: string, isBlocked = false) => startFailure(said(why), { isBlocked });
const REJECTED = 'SDK auth failed: Dynamic Client Registration rejected';

describe('why Claude Code could not sign in to a server', () => {
  it.each([
    {
      why: 'SDK auth failed: Incompatible auth server: does not support dynamic client registration',
      ...{ problem: 'client_required', message: /lets no program register itself/ },
    },
    { why: `${REJECTED} (HTTP 403): Forbidden`, problem: 'refused', message: /403/ },
    { why: `${REJECTED} (HTTP 404): `, problem: 'unavailable', message: /no OAuth sign-in/ },
    {
      why: 'OAuth callback port 8765 is already in use — another process may be holding it.',
      ...{ problem: 'unavailable', message: /callback port/ },
    },
    {
      why: 'SDK auth failed: ECONNREFUSED: Unable to connect.',
      ...{ problem: 'unavailable', message: /cannot be reached/ },
    },
    {
      why: 'SDK auth failed: [ { "expected": "string" } ]',
      ...{ problem: 'unavailable', message: /does not say why/ },
    },
  ])('$why', ({ why, problem, message }) => {
    expect(start(why)).toMatchObject({ problem, message: expect.stringMatching(message) as string });
  });

  it('knows a refusal of this installation from one of the server', () => {
    expect(start(`${REJECTED} (HTTP 403): `, true).message).toContain('this installation');
    expect(start(`${REJECTED} (HTTP 403): `).message).toContain('the server refused');
  });

  it('says it when the client was not accepted, and repeats nothing that was pasted', () => {
    const address = 'http://localhost:8765/callback?code=synthetic-code&state=s';
    const failed = finishFailure(`${address}\r\n${said('invalid_client')}`, address);
    expect(failed).toMatchObject({ problem: 'client_required' });
    expect(failed.message).not.toContain('synthetic-code');
    expect(finishFailure(said('invalid_grant'), address).problem).toBe('code_refused');
    const denied = 'http://localhost:8765/callback?error=access_denied';
    expect(finishFailure(said('access_denied'), denied).problem).toBe('refused');
  });
});
