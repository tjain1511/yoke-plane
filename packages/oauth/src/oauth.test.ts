import { createOutboundFetch } from '@yoke/config/outbound';
import { type OAuthFixture, startOAuthFixture } from '@yoke/testing/oauth';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  authorizationUrl,
  discover,
  isExpired,
  type OAuthClient,
  OAuthError,
  type OAuthGrant,
  type OAuthOptions,
  parseGrant,
  redeemCode,
  refreshGrant,
  registerClient,
  revokeGrant,
} from './index.ts';

const REDIRECT = 'https://yoke.test/oauth/connectors/callback';
const NOW = new Date('2026-12-29T12:00:00Z');
const VERIFIER = 'synthetic-verifier-that-is-long-enough-for-pkce-0123456789';

let fixture: OAuthFixture;
const fetch = createOutboundFetch({ allowPrivate: true, timeoutMs: 500, maxResponseBytes: 100_000 });
const options: OAuthOptions = { fetch, allowInsecure: true };

beforeEach(async () => {
  fixture = await startOAuthFixture();
});
afterEach(() => fixture.close());

const failureOf = async (work: Promise<unknown>) => {
  const error: unknown = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  return error instanceof OAuthError ? error.failure : error;
};

const register = async (): Promise<OAuthClient> => {
  const { server, scopes } = await discover(fixture.url, options);
  return registerClient(server, { redirectUri: REDIRECT, scopes, clientUri: 'https://yoke.test' }, options);
};

/** What the browser brings back after signing in as `login`. */
async function visit(client: OAuthClient, { state = 's1', login = 'ada' } = {}): Promise<URLSearchParams> {
  const { server, resource, scopes } = await discover(fixture.url, options);
  const input = { clientId: client.clientId, redirectUri: REDIRECT, scopes, resource, state };
  const url = authorizationUrl(server, { ...input, verifier: VERIFIER });
  const response = await fetch(`${url}&login=${login}`);
  return new URL(response.headers.get('location') ?? '').searchParams;
}
async function redeem(client: OAuthClient, callback: URLSearchParams, verifier = VERIFIER) {
  const { server, resource } = await discover(fixture.url, options);
  const context = { server, client, resource, now: NOW };
  return redeemCode(context, { callback, state: 's1', verifier, redirectUri: REDIRECT }, options);
}
async function context(client: OAuthClient) {
  const { server, resource } = await discover(fixture.url, options);
  return { server, client, resource, now: NOW };
}

describe('discovery', () => {
  it('finds the server, its scopes and endpoints from the address of the connector', async () => {
    expect(await discover(fixture.url, options)).toEqual({
      resource: fixture.url,
      scopes: ['mcp:tools'],
      server: {
        issuer: fixture.issuer,
        authorizationEndpoint: `${fixture.issuer}/authorize`,
        tokenEndpoint: `${fixture.issuer}/token`,
        registrationEndpoint: `${fixture.issuer}/register`,
        revocationEndpoint: `${fixture.issuer}/revoke`,
        tokenAuthMethods: ['none', 'client_secret_basic', 'client_secret_post'],
        namesIssuer: true,
      },
    });
  });

  it.each([
    ['metadata of another server', { metadataIssuer: 'https://evil.test' }, 'issuer_mismatch'],
    ['a resource on another server', { resource: 'https://evil.test/mcp' }, 'issuer_mismatch'],
    ['a server without PKCE', { noPkce: true }, 'not_supported'],
    ['no resource metadata', { noResourceMetadata: true }, 'not_supported'],
    ['an endless answer', { slowPath: '/.well-known/oauth-authorization-server/as' }, 'unreachable'],
    ['a huge answer', { oversizedPath: '/.well-known/oauth-protected-resource/mcp' }, 'unreachable'],
  ])('refuses %s', async (_what, faults, failure) => {
    Object.assign(fixture.faults, faults);
    expect(await failureOf(discover(fixture.url, options))).toBe(failure);
  });

  it('refuses metadata about another path of the same server', async () => {
    fixture.faults.resource = `${fixture.url}-other`;
    expect(await failureOf(discover(fixture.url, options))).toBe('issuer_mismatch');
  });

  it('does not follow a redirect to another address', async () => {
    const path = '/.well-known/oauth-protected-resource/mcp';
    fixture.faults.redirect = { path, to: `${fixture.issuer}/elsewhere` };
    expect(await failureOf(discover(fixture.url, options))).toBe('not_supported');
  });

  it('does not reach private addresses unless the installation allows them', async () => {
    const guarded = createOutboundFetch({ allowPrivate: false, timeoutMs: 500, maxResponseBytes: 1_000 });
    expect(await failureOf(discover(fixture.url, { fetch: guarded, allowInsecure: false }))).toBe(
      'unreachable',
    );
    expect(fixture.counts.refused).toBe(0);
  });
});

describe('a sign-in', () => {
  it('gives the tokens of the person who signed in', async () => {
    const client = await register();
    expect(client).toMatchObject({ clientSecret: null, authMethod: 'none' });
    const grant = await redeem(client, await visit(client));
    expect(grant).toMatchObject({
      v: 1,
      issuer: fixture.issuer,
      clientId: client.clientId,
      expiresAt: '2026-12-29T13:00:00.000Z',
      scopes: ['mcp:tools'],
    });
    expect(parseGrant(JSON.stringify(grant))).toEqual(grant);
    expect(fixture.signIns()).toEqual(['ada']);
  });

  it.each([['basic'], ['post']])('proves a client secret with %s', async (method) => {
    const clientSecret = 'synthetic secret: with & characters';
    fixture.addClient({ clientId: 'entered', clientSecret, redirectUri: REDIRECT });
    const client = { clientId: 'entered', clientSecret, authMethod: `client_secret_${method}` };
    expect((await redeem(client, await visit(client))).clientId).toBe('entered');
    const wrong = { ...client, clientSecret: 'wrong' };
    expect(await failureOf(redeem(wrong, await visit(client)))).toBe('client_refused');
  });

  describe('with a client that somebody entered', () => {
    const entered = {
      clientId: '123-abc_d.apps.example.test',
      clientSecret: 'synthetic-secret_with.marks',
      authMethod: null,
    };
    beforeEach(() => {
      fixture.addClient({ ...entered, redirectUri: REDIRECT });
    });

    it.each(['header', 'body'] as const)(
      'finds out that the server takes the secret only in the %s, for every request',
      async (place) => {
        fixture.faults.secretOnlyIn = place;
        const grant = await redeem(entered, await visit(entered));
        const next = await refreshGrant(await context(entered), grant, options);
        expect(await revokeGrant(await context(entered), next, options)).toBe(true);
        expect(fixture.signIns()).toEqual([]);
      },
    );

    it('says that a sign-in has ended, and not that the client is refused, after the second way', async () => {
      fixture.faults.secretOnlyIn = 'header';
      const grant = await redeem(entered, await visit(entered));
      fixture.endSignIns();
      expect(await failureOf(refreshGrant(await context(entered), grant, options))).toBe('refused');
    });

    it.each([
      ['unauthorized_client', 'client_refused'],
      ['invalid_grant', 'refused'],
      ['server_error', 'unreachable'],
    ])('does not send a code again after %s, which may have used it up', async (tokenError, failure) => {
      fixture.faults.tokenError = tokenError;
      expect(await failureOf(redeem(entered, await visit(entered)))).toBe(failure);
      expect(fixture.counts.believed).toBe(1);
    });

    it('still says that the client is refused when its secret is wrong', async () => {
      const wrong = { ...entered, clientSecret: 'wrong' };
      expect(await failureOf(redeem(wrong, await visit(entered)))).toBe('client_refused');
    });
  });

  it('sends Basic credentials that a server can read without decoding them', async () => {
    fixture.faults.rawBasic = true;
    const clientSecret = 'synthetic-secret_with.marks';
    const client = { clientId: '123-abc_d.example.test', clientSecret, authMethod: 'client_secret_basic' };
    fixture.addClient({ ...client, redirectUri: REDIRECT });
    expect((await redeem(client, await visit(client))).clientId).toBe(client.clientId);
  });

  it('is refused with another verifier, another state, or an answer of another issuer', async () => {
    const client = await register();
    const other = 'another-verifier-that-is-long-enough-for-pkce-0123456789';
    expect(await failureOf(redeem(client, await visit(client), other))).toBe('refused');
    expect(await failureOf(redeem(client, await visit(client, { state: 's2' })))).toBe('issuer_mismatch');
    fixture.faults.issuer = 'https://evil.test';
    expect(await failureOf(redeem(client, await visit(client)))).toBe('issuer_mismatch');
    // The server says that it always names itself, so an answer that does not is not its own.
    const unnamed = await visit(client);
    unnamed.delete('iss');
    expect(await failureOf(redeem(client, unnamed))).toBe('issuer_mismatch');
    expect(fixture.signIns()).toEqual([]);
  });

  it('can be refused by the person', async () => {
    const client = await register();
    const callback = new URLSearchParams({ error: 'access_denied', state: 's1', iss: fixture.issuer });
    expect(await failureOf(redeem(client, callback))).toBe('access_denied');
  });
});

describe('registering the platform', () => {
  it('takes an answer with status 200, which servers such as ClickUp give instead of 201', async () => {
    fixture.faults.registrationStatus = 200;
    const client = await register();
    expect(client.clientId).toMatch(/^client-/);
    const tokens = await redeem(client, await visit(client));
    expect(tokens.accessToken).toBeTruthy();
  });

  it('says that the server refuses when it registers only clients it knows, as Figma does', async () => {
    fixture.faults.registrationForbidden = true;
    expect(await failureOf(register())).toBe('refused');
  });
});

describe('a grant', () => {
  let client: OAuthClient;
  let grant: OAuthGrant;
  beforeEach(async () => {
    client = await register();
    grant = await redeem(client, await visit(client));
  });

  it('expires a little early', () => {
    const at = (time: string) => isExpired(grant, new Date(time));
    expect([at('2026-12-29T12:59:29Z'), at('2026-12-29T12:59:31Z')]).toEqual([false, true]);
    expect(isExpired({ expiresAt: null }, NOW)).toBe(false);
  });

  it('is renewed with the next refresh token, and ends when one is used twice', async () => {
    const next = await refreshGrant(await context(client), grant, options);
    expect(next.refreshToken).not.toBe(grant.refreshToken);
    expect(next.accessToken).not.toBe(grant.accessToken);
    expect(await failureOf(refreshGrant(await context(client), grant, options))).toBe('refused');
    expect(fixture.counts.reuses).toBe(1);
    expect(await failureOf(refreshGrant(await context(client), next, options))).toBe('refused');
  });

  it.each([
    ['invalid_grant', 'refused'],
    ['invalid_client', 'client_refused'],
    ['server_error', 'unreachable'],
    ['temporarily_unavailable', 'unreachable'],
  ])('after %s counts as %s', async (refreshError, failure) => {
    fixture.faults.refreshError = refreshError;
    expect(await failureOf(refreshGrant(await context(client), grant, options))).toBe(failure);
  });

  it('is never sent to another server or for another client', async () => {
    const elsewhere = { ...grant, issuer: 'https://other.test' };
    expect(await failureOf(refreshGrant(await context(client), elsewhere, options))).toBe('refused');
    expect(await revokeGrant(await context(client), elsewhere, options)).toBe(false);
    const another = { ...client, clientId: 'another' };
    expect(await failureOf(refreshGrant(await context(another), grant, options))).toBe('refused');
    expect(fixture.counts).toMatchObject({ refreshes: 0, revocations: 0 });
  });

  it('can be revoked where the server offers it', async () => {
    fixture.faults.noRevocation = true;
    expect(await revokeGrant(await context(client), grant, options)).toBe(false);
    fixture.faults.noRevocation = false;
    expect(await revokeGrant(await context(client), grant, options)).toBe(true);
    expect(fixture.signIns()).toEqual([]);
  });

  it('never shows up in an error', async () => {
    fixture.faults.refreshError = 'invalid_grant';
    const error: unknown = await refreshGrant(await context(client), grant, options).catch(
      (thrown: unknown) => thrown,
    );
    const { message, stack, cause } = error as Error;
    const shown = JSON.stringify({ message, stack, cause });
    for (const secret of fixture.issued) expect(shown).not.toContain(secret);
  });
});
