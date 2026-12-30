import { describe, expect, it, vi } from 'vitest';
import { ME, PROJECT_ID, sessions } from '../demo/demo-data.ts';
import { harnessAccounts, providerDetails } from '../demo/demo-settings.ts';
import { apiError, FakeServer, page } from '../testing/fake-server.ts';
import { answerSettings } from '../testing/settings-answers.ts';
import { ApiError } from './api-error.ts';
import { createApiClient } from './client.ts';
import { shouldRetry } from './queries.ts';

const [session] = sessions(0);
if (!session) throw new Error('no example session');
const SESSION = `/api/v1/orgs/acme/sessions/${session.id}`;

function setup(server = new FakeServer()) {
  const onUnauthenticated = vi.fn();
  return { server, onUnauthenticated, api: createApiClient({ fetch: server.fetch, onUnauthenticated }) };
}
const caught = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.fail('should have been refused'),
    (error: unknown) => error as ApiError,
  );

it('returns answers that fit the contract and refuses others', async () => {
  const { server, api } = setup();
  server.on(`GET ${SESSION}`, () => Response.json({ ...session, addedLater: true }));
  expect(await api.session('acme', session.id)).toEqual(session);

  server.on(`GET ${SESSION}`, () => Response.json({ ...session, status: 'melted' }));
  expect(await caught(api.session('acme', session.id))).toMatchObject({ code: 'invalid_response' });
});

it('sends credentials with every request', async () => {
  const fetch = vi.fn(() => Promise.resolve(Response.json(ME)));
  await createApiClient({ fetch, onUnauthenticated: () => undefined }).me();
  expect(fetch).toHaveBeenCalledWith('/api/v1/me', expect.objectContaining({ credentials: 'include' }));
});

it('puts filters and cursors in the query, escaped', async () => {
  const { server, api } = setup();
  server.on('GET /api/v1/orgs/acme/sessions', () => page([]));
  await api.sessions('acme', { owner: 'all', status: 'archived', cursor: 'a&b=c' });
  expect(Object.fromEntries(server.calls[0]?.query ?? [])).toEqual({
    owner: 'all',
    status: 'archived',
    cursor: 'a&b=c',
    limit: '25',
  });
});

describe('errors', () => {
  it('maps the envelope', async () => {
    const { server, api } = setup();
    server.on(`GET ${SESSION}`, () =>
      Response.json(
        { error: { code: 'quota_exceeded', message: 'Full', details: { limit: 3 } } },
        { status: 409 },
      ),
    );
    const error = await caught(api.session('acme', session.id));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      code: 'quota_exceeded',
      message: 'Full',
      status: 409,
      details: { limit: 3 },
    });
  });

  it.each([
    [404, 'not_found'],
    [502, 'internal'],
  ])('understands status %d without an envelope as %s', async (status, code) => {
    const { server, api } = setup();
    server.on(`GET ${SESSION}`, () => new Response('<html>proxy</html>', { status }));
    expect(await caught(api.session('acme', session.id))).toMatchObject({ code, status });
  });

  it('calls a failed connection a network error', async () => {
    const { api } = setup();
    expect(await caught(api.session('acme', session.id))).toMatchObject({ code: 'network', status: 0 });
  });

  it('retries only what can get better', () => {
    expect(shouldRetry(0, new ApiError('network', '', 0))).toBe(true);
    expect(shouldRetry(0, new ApiError('internal', '', 503))).toBe(true);
    expect(shouldRetry(0, new ApiError('forbidden', '', 403))).toBe(false);
    expect(shouldRetry(2, new ApiError('network', '', 0))).toBe(false);
  });
});

describe('signed out', () => {
  it('is an answer for me(), not an error', async () => {
    const { api, onUnauthenticated } = setup(new FakeServer(null));
    expect(await api.me()).toBeNull();
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it('goes to the sign-in from any other request', async () => {
    const { server, api, onUnauthenticated } = setup();
    server.on(`GET ${SESSION}`, () => apiError(401, 'unauthenticated'));
    expect(await caught(api.session('acme', session.id))).toMatchObject({ code: 'unauthenticated' });
    expect(onUnauthenticated).toHaveBeenCalledOnce();
  });
});

describe('unsafe requests', () => {
  it('carry the CSRF token learned from me(), and safe ones do not', async () => {
    const { server, api } = setup();
    server
      .on(`GET ${SESSION}`, () => Response.json(session))
      .on(`PATCH ${SESSION}`, () => Response.json(session))
      .on('POST /auth/logout', () => new Response(null, { status: 204 }));
    await api.me();
    await api.session('acme', session.id);
    await api.updateSession('acme', session.id, { title: 'New' });
    await api.signOut();
    expect(server.calls.map(({ headers }) => headers.get('x-csrf-token'))).toEqual([
      null,
      null,
      ME.csrfToken,
      ME.csrfToken,
    ]);
  });

  it('carry the idempotency key the caller gives, the same on a retry', async () => {
    const { server, api } = setup();
    const accepted = { messageId: session.id, turnId: session.id };
    server
      .on('POST /api/v1/orgs/acme/sessions', () => Response.json(session, { status: 201 }))
      .on(`POST ${SESSION}/messages`, () => Response.json(accepted, { status: 202 }));
    await api.createSession('acme', { projectId: PROJECT_ID, harness: 'fake' }, 'key-1');
    await api.postMessage('acme', session.id, { body: 'Hi' }, 'key-2');
    await api.postMessage('acme', session.id, { body: 'Hi' }, 'key-2');
    expect(server.calls.map(({ headers }) => headers.get('idempotency-key'))).toEqual([
      'key-1',
      'key-2',
      'key-2',
    ]);
  });
});

describe('settings', () => {
  const PROFILES = '/api/v1/orgs/acme/provider-profiles';
  const ACCOUNTS = '/api/v1/orgs/acme/harness-accounts';
  const [profile] = providerDetails(0);
  const [account] = harnessAccounts(0);
  if (!profile || !account) throw new Error('no examples');

  it.each([
    ['createProviderProfile', 'POST', PROFILES, { kind: 'local', name: 'Local' }],
    ['addProviderProfileVersion', 'POST', `${PROFILES}/${profile.id}/versions`, { config: { region: 'eu' } }],
    ['validateProviderProfile', 'POST', `${PROFILES}/${profile.id}/validate`, { version: 2 }],
    ['enableProviderProfile', 'POST', `${PROFILES}/${profile.id}/enable`, { version: 2 }],
    ['disableProviderProfile', 'POST', `${PROFILES}/${profile.id}/disable`, undefined],
    ['providerProfile', 'GET', `${PROFILES}/${profile.id}`, undefined],
  ] as const)('%s asks for the right thing', async (name, method, path, body) => {
    const { server, api } = setup();
    server.on(`${method} ${path}`, () => Response.json(profile));
    await api.me();
    const { id } = profile;
    const answer = await {
      createProviderProfile: () => api.createProviderProfile('acme', { kind: 'local', name: 'Local' }),
      addProviderProfileVersion: () =>
        api.addProviderProfileVersion('acme', id, { config: { region: 'eu' } }),
      validateProviderProfile: () => api.validateProviderProfile('acme', id, 2),
      enableProviderProfile: () => api.enableProviderProfile('acme', id, 2),
      disableProviderProfile: () => api.disableProviderProfile('acme', id),
      providerProfile: () => api.providerProfile('acme', id),
    }[name]();
    expect(answer).toEqual(profile);
    const [call] = server.callsTo(`${method} ${path}`);
    expect(call?.body).toEqual(body);
    expect(call?.headers.get('x-csrf-token')).toBe(method === 'GET' ? null : ME.csrfToken);
  });

  it('creates, rotates and removes harness accounts', async () => {
    const { server, api } = setup();
    const input = {
      harness: 'codex',
      mode: 'api_key',
      label: 'Mine',
      scope: 'personal',
      credential: 'synthetic',
    } as const;
    const answer = () => Response.json(account);
    server
      .on(`POST ${ACCOUNTS}`, answer)
      .on(`POST ${ACCOUNTS}/${account.id}/rotate`, answer)
      .on(`DELETE ${ACCOUNTS}/${account.id}`, () => Response.json({ ...account, status: 'revoked' }));
    await api.me();
    await api.createHarnessAccount('acme', input);
    await api.rotateHarnessAccount('acme', account.id, 'synthetic-2');
    expect(await api.removeHarnessAccount('acme', account.id)).toMatchObject({ status: 'revoked' });
    const [, create, rotate, remove] = server.calls;
    expect(create?.body).toEqual(input);
    expect(rotate?.body).toEqual({ credential: 'synthetic-2' });
    expect(remove?.headers.get('x-csrf-token')).toBe(ME.csrfToken);
  });

  it('reads harnesses, accounts and profiles', async () => {
    const { server, api } = setup();
    answerSettings(server);
    expect((await api.harnesses('acme')).items.map(({ kind }) => kind)).toContain('antigravity');
    expect((await api.harnessAccounts('acme')).items[0]?.label).toBe(account.label);
    expect((await api.providerProfiles('acme')).offeredKinds).toEqual([
      'daytona',
      'aws-ec2',
      'railway',
      'local',
    ]);
  });
});
