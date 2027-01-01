import type { ConnectorDetail, ConnectorOAuthStart } from '@yoke/contracts';
import { type OAuthFixture, startOAuthFixture } from '@yoke/testing/oauth';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TestBrowser } from '../../api/src/testing/api.ts';
import {
  call,
  gatewayUrlOf,
  openClient,
  ORG,
  type RunningTurn,
  startTestGateway,
  type TestGateway,
  toolNames,
} from './testing/gateway.ts';

const CALLBACK = 'http://127.0.0.1:5173/oauth/connectors/callback';

let gateway: TestGateway;
let fixture: OAuthFixture;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
/** Of every fixture so far, for the last test. */
const issued: string[] = [];
const cleanups: (() => unknown)[] = [];

beforeAll(async () => {
  gateway = await startTestGateway();
  const { api } = gateway;
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
  member2 = await api.browser('member2@example.test');
});
beforeEach(async () => {
  fixture = await startOAuthFixture();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  issued.push(...fixture.issued);
  await fixture.close();
});
afterAll(() => gateway.close());

let count = 0;
async function connector(extra: object = {}, owner = admin) {
  const created = await gateway.addConnector(owner, {
    name: `oauth-${String(++count)}`,
    displayName: 'Signed in to',
    scope: 'organization',
    transport: 'http',
    url: fixture.url,
    auth: 'oauth',
    policy: { defaultEffect: 'allow', allowReadOnly: false, locked: false },
    ...extra,
  });
  return { id: created.id, name: created.name, whoami: `${created.name}__whoami_marker` };
}
const pathOf = (id: string) => `${ORG}/connectors/${id}`;
const start = async (browser: TestBrowser, id: string): Promise<ConnectorOAuthStart> => {
  const answer = await browser.call<ConnectorOAuthStart>('POST', `${pathOf(id)}/oauth/start`);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
};
/** Why a sign-in could not start. */
const refusedStart = async (browser: TestBrowser, id: string) => {
  const { status, body } = await browser.call('POST', `${pathOf(id)}/oauth/start`);
  return `${String(status)} ${body.error.code} ${String(body.error.details?.['reason'])}`;
};
/** The person signs in at the server, which sends them back with this path. */
async function visit({ authorizationUrl }: ConnectorOAuthStart, answer: string): Promise<string> {
  const response = await fetch(`${authorizationUrl}&${answer}`, { redirect: 'manual' });
  const location = response.headers.get('location') ?? '';
  expect(location.startsWith(`${CALLBACK}?`), location).toBe(true);
  return location.slice(new URL(location).origin.length);
}
/** The browser follows the way back. Returns where it ends up. */
async function comeBack(browser: TestBrowser, path: string): Promise<string> {
  const response = await browser.fetch('GET', path);
  expect(response.status).toBe(302);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  return response.headers.get('location') ?? '';
}
const signIn = async (browser: TestBrowser, id: string, login: string) =>
  comeBack(browser, await visit(await start(browser, id), `login=${login}`));
const pageOf = (id: string, result: string) => `/o/acme/settings/connectors/${id}?signIn=${result}`;

const detail = async (browser: TestBrowser, id: string) =>
  (await browser.get<ConnectorDetail>(pathOf(id))).body;
const audited = async (action: string) =>
  (await gateway.api.audit()).filter((entry) => entry.action === `connector.${action}`);

async function turn(browser: TestBrowser, connectorIds: string[]) {
  const running = await gateway.startTurn(browser, connectorIds);
  cleanups.push(() => {
    running.runtime.drop();
  });
  const client = await openClient(running);
  cleanups.push(() => client.close());
  return { ...running, client };
}
const deniedIn = async ({ session }: Pick<RunningTurn, 'session'>) =>
  (await gateway.events(session.id)).flatMap((event) =>
    event.type === 'connector.denied' ? [event.code] : [],
  );

describe('signing in', () => {
  it('gives each person their own account at the connector', async () => {
    const one = await connector();
    expect(await detail(member, one.id)).toMatchObject({
      needsCredential: true,
      credential: null,
      oauth: { status: 'signed_out', issuer: null, client: null },
    });
    expect(await signIn(member, one.id, 'ada')).toBe(pageOf(one.id, 'success'));
    expect((await detail(member2, one.id)).oauth?.status).toBe('signed_out');
    expect(await signIn(member2, one.id, 'bob')).toBe(pageOf(one.id, 'success'));
    // The platform is one client, however many people sign in.
    expect(fixture.counts.registrations).toBe(1);
    expect(await detail(member, one.id)).toMatchObject({
      needsCredential: false,
      oauth: {
        status: 'signed_in',
        issuer: fixture.issuer,
        client: { source: 'registered', hasSecret: false },
      },
    });

    const [first, second] = [await turn(member, [one.id]), await turn(member2, [one.id])];
    expect(await toolNames(first.client)).toEqual([one.whoami]);
    expect(await call(first.client, one.whoami)).toBe('ada:m');
    expect(await call(second.client, one.whoami)).toBe('bob:m');
  });

  it('is refused when the browser belongs to somebody else, and the state is used up', async () => {
    const one = await connector();
    const path = await visit(await start(member, one.id), 'login=mallory');
    expect(await comeBack(member2, path)).toBe('/?signIn=failed&reason=wrong_user');
    expect(await comeBack(member, path)).toBe('/?signIn=failed&reason=expired');
    const anonymous = await fetch(
      `${gateway.api.url}${await visit(await start(member, one.id), 'login=mallory')}`,
      { redirect: 'manual' },
    );
    expect(anonymous.headers.get('location')).toBe('/?signIn=failed&reason=wrong_user');
    expect(fixture.signIns()).toEqual([]);
    expect((await detail(member, one.id)).oauth?.status).toBe('signed_out');
    expect((await detail(member2, one.id)).oauth?.status).toBe('signed_out');
  });

  it('works once and for ten minutes', async () => {
    const one = await connector();
    const path = await visit(await start(member, one.id), 'login=ada');
    expect(await comeBack(member, path)).toBe(pageOf(one.id, 'success'));
    expect(await comeBack(member, path)).toBe('/?signIn=failed&reason=expired');
    const late = await visit(await start(member, one.id), 'login=eve');
    gateway.api.clock.advance(601);
    expect(await comeBack(member, late)).toBe(pageOf(one.id, 'failed&reason=expired'));
    expect(fixture.signIns()).toEqual(['ada']);
    expect(await comeBack(member, '/oauth/connectors/callback?code=x&state=made-up')).toBe(
      '/?signIn=failed&reason=expired',
    );
  });

  it('cannot be started through another organization', async () => {
    const one = await connector();
    const other = `/api/v1/orgs/globex/connectors/${one.id}/oauth/start`;
    expect((await admin.call('POST', other)).status).toBe(403);
    expect((await member.call('POST', other)).status).toBe(404);
  });

  it('comes back with the reason when it does not work', async () => {
    const one = await connector();
    expect(await comeBack(member, await visit(await start(member, one.id), 'deny=1'))).toBe(
      pageOf(one.id, 'denied&reason=access_denied'),
    );
    fixture.faults.issuer = 'https://evil.test';
    expect(await signIn(member, one.id, 'ada')).toBe(pageOf(one.id, 'failed&reason=issuer_mismatch'));
    fixture.resetFaults();
    fixture.faults.oversizedPath = '/as/token';
    expect(await signIn(member, one.id, 'ada')).toBe(pageOf(one.id, 'failed&reason=unreachable'));
    fixture.resetFaults();
    // Something in between swapped the challenge, so the code is worthless with the real verifier.
    const started = await start(member, one.id);
    const url = new URL(started.authorizationUrl);
    url.searchParams.set('code_challenge', 'A'.repeat(43));
    const swapped = await visit({ ...started, authorizationUrl: url.href }, 'login=ada');
    expect(await comeBack(member, swapped)).toBe(pageOf(one.id, 'failed&reason=refused'));
    const failures = (await audited('sign_in')).filter(({ detail: { issuer } }) => issuer === fixture.issuer);
    expect(failures.map(({ outcome, detail: { reason } }) => [outcome, reason])).toEqual([
      ['denied', 'access_denied'],
      ['failed', 'issuer_mismatch'],
      ['failed', 'unreachable'],
      ['failed', 'refused'],
    ]);
  });

  it('does not start with a server that lacks what is needed', async () => {
    const one = await connector();
    fixture.faults.noPkce = true;
    expect(await refusedStart(member, one.id)).toBe('422 connector_sign_in_failed not_supported');
    fixture.resetFaults();
    fixture.faults.metadataIssuer = 'https://evil.test';
    expect(await refusedStart(member, one.id)).toBe('422 connector_sign_in_failed issuer_mismatch');
    fixture.resetFaults();
    fixture.faults.noRegistration = true;
    expect(await refusedStart(member, one.id)).toBe('422 connector_sign_in_failed client_required');
    // It offers to register, and takes only the clients it knows.
    fixture.resetFaults();
    fixture.faults.registrationForbidden = true;
    expect(await refusedStart(member, one.id)).toBe('422 connector_sign_in_failed client_required');
  });

  it('needs a browser: an API token cannot start it', async () => {
    const one = await connector();
    const { status, body } = await member.post<{ token: string }>('/api/v1/me/tokens', {
      organizationId: gateway.api.acme.organizationId,
      name: 'Laptop',
      scopes: ['connector.use'],
    });
    expect(status).toBe(201);
    const program = gateway.api.program(body.token);
    expect((await program.get(pathOf(one.id))).status).toBe(200);
    expect(await refusedStart(program, one.id)).toBe('403 forbidden undefined');
    const unprotected = await member.fetch('POST', `${pathOf(one.id)}/oauth/start`, undefined, {
      'x-csrf-token': 'wrong',
    });
    expect(unprotected.status).toBe(403);
  });
});

describe('a client that an admin entered', () => {
  const SECRET = 'synthetic-oauth-entered-client-secret';
  it('is used instead of registering, and a new one ends the sign-ins made with it', async () => {
    issued.push(SECRET, Buffer.from(`entered:${SECRET}`).toString('base64'));
    fixture.faults.noRegistration = true;
    // So the secret goes both ways, and what is said about the first refusal is searched for it below.
    fixture.faults.secretOnlyIn = 'header';
    fixture.addClient({ clientId: 'entered', clientSecret: SECRET, redirectUri: CALLBACK });
    const one = await connector();
    const put = (browser: TestBrowser, body: object) =>
      browser.call<ConnectorDetail>('PUT', `${pathOf(one.id)}/oauth`, body);
    const client = { clientId: 'entered', clientSecret: SECRET };
    expect((await put(member, { client })).status).toBe(403);
    const { body } = await put(admin, { client, scopes: ['mcp:tools', 'extra'] });
    expect(body.oauth).toEqual({
      status: 'signed_out',
      issuer: null,
      scopes: ['mcp:tools', 'extra'],
      client: { clientId: 'entered', source: 'entered', hasSecret: true, callbackPort: null },
    });
    const { authorizationUrl } = await start(member, one.id);
    expect(new URL(authorizationUrl).searchParams.get('scope')).toBe('mcp:tools extra');
    expect(await signIn(member, one.id, 'ada')).toBe(pageOf(one.id, 'success'));

    // Other scopes for the same client change nothing for those who are signed in.
    await put(admin, { client: { clientId: 'entered' } });
    expect((await detail(member, one.id)).oauth).toMatchObject({
      status: 'signed_in',
      client: { hasSecret: true },
    });
    await put(admin, { client: { clientId: 'another' } });
    expect((await detail(member, one.id)).oauth).toMatchObject({ status: 'signed_out', issuer: null });
    expect(fixture.signIns()).toEqual([]);
  });

  it('is never sent to another sign-in server than its own', async () => {
    fixture.addClient({ clientId: 'entered', clientSecret: SECRET, redirectUri: CALLBACK });
    const one = await connector();
    const client = { clientId: 'entered', clientSecret: SECRET };
    await admin.call('PUT', `${pathOf(one.id)}/oauth`, { client });
    expect(await signIn(member, one.id, 'ada')).toBe(pageOf(one.id, 'success'));
    const { db } = gateway.api;
    await db.owner
      .updateTable('connector_oauth')
      .set({ server: JSON.stringify({ issuer: 'https://before.test' }) })
      .where('connector_id', '=', one.id)
      .execute();
    expect(await refusedStart(member, one.id)).toBe('422 connector_sign_in_failed issuer_mismatch');
  });

  it('is the only way in: a value cannot be stored in place of a sign-in', async () => {
    const one = await connector();
    const answer = await member.call('PUT', `${pathOf(one.id)}/credential`, { credential: 'x' });
    expect([answer.status, answer.body.error.code]).toEqual([400, 'validation_failed']);
  });
});

describe('a token that has ended', () => {
  it('is renewed once for many calls at once, in every gateway', async () => {
    const one = await connector();
    await signIn(member, one.id, 'ada');
    const running = await turn(member, [one.id]);
    expect(await call(running.client, one.whoami)).toBe('ada:m');
    const address = new URL(gatewayUrlOf(running));
    const replica = new URL(await gateway.startReplica());
    address.host = replica.host;
    const second = await openClient({ start: { ...running.start, gatewayUrl: address.href } });
    cleanups.push(() => second.close());

    // The server ends it early, so only the answers tell. The delay lets every call run into it.
    for (const round of ['first', 'second']) {
      const before = { ...fixture.counts };
      fixture.expireAccessTokens();
      fixture.faults.refreshDelayMs = 300;
      const answers = await Promise.all(
        Array.from({ length: 12 }, (_, index) =>
          call(index % 2 === 0 ? running.client : second, one.whoami, { marker: String(index) }),
        ),
      );
      expect(answers).toEqual(Array.from({ length: 12 }, (_, index) => `ada:${String(index)}`));
      expect(fixture.counts.refreshes - before.refreshes, round).toBe(1);
      expect(fixture.counts.reuses).toBe(0);
    }
  });

  it('is renewed before the call when the time says so', async () => {
    fixture.tokenSeconds = 60;
    const one = await connector();
    await signIn(member, one.id, 'ada');
    const { client } = await turn(member, [one.id]);
    expect(await call(client, one.whoami)).toBe('ada:m');
    gateway.api.clock.advance(45);
    const { refused } = fixture.counts;
    expect(await call(client, one.whoami)).toBe('ada:m');
    expect(fixture.counts).toMatchObject({ refreshes: 1, refused });
  });

  it('asks for a new sign-in when it cannot be renewed, and the connector is left alone', async () => {
    const one = await connector();
    await signIn(member, one.id, 'ada');
    const running = await turn(member, [one.id]);
    expect(await call(running.client, one.whoami)).toBe('ada:m');
    fixture.endSignIns();
    const refusal = /^ERROR The tool was not run: the sign-in of the session's owner .* has ended/;
    expect(await call(running.client, one.whoami)).toMatch(refusal);
    expect(await detail(member, one.id)).toMatchObject({
      needsCredential: true,
      oauth: { status: 'sign_in_again' },
    });
    const before = { ...fixture.counts };
    expect(await call(running.client, one.whoami)).toMatch(refusal);
    expect(fixture.counts).toEqual(before);
    expect(await deniedIn(running)).toEqual(['sign_in_required', 'sign_in_required']);

    // The turn that runs feels the new sign-in at once.
    expect(await signIn(member, one.id, 'ada')).toBe(pageOf(one.id, 'success'));
    expect(await call(running.client, one.whoami)).toBe('ada:m');
  });

  it('stays usable when the server is only down for a moment', async () => {
    const one = await connector();
    await signIn(member, one.id, 'ada');
    const running = await turn(member, [one.id]);
    expect(await call(running.client, one.whoami)).toBe('ada:m');
    fixture.expireAccessTokens();
    fixture.faults.refreshError = 'server_error';
    expect(await call(running.client, one.whoami)).toMatch(/the sign-in could not be renewed/);
    expect(await deniedIn(running)).toEqual(['upstream_error']);
    expect((await detail(member, one.id)).oauth?.status).toBe('signed_in');
    fixture.resetFaults();
    expect(await call(running.client, one.whoami)).toBe('ada:m');
  });

  it('is renewed when the tools are listed', async () => {
    const one = await connector();
    await signIn(member, one.id, 'ada');
    fixture.expireAccessTokens();
    const { body } = await member.call<ConnectorDetail>('POST', `${pathOf(one.id)}/refresh`);
    expect(body.discovery).toMatchObject({ problem: null, toolCount: 1 });
    expect(fixture.counts.refreshes).toBe(1);
    fixture.endSignIns();
    const failed = await member.call<ConnectorDetail>('POST', `${pathOf(one.id)}/refresh`);
    expect(failed.body.discovery.problem).toMatch(/sign-in .* has ended/);
  });

  it('registers the platform again when the server forgot it', async () => {
    const one = await connector();
    await signIn(member, one.id, 'ada');
    const { client } = await turn(member, [one.id]);
    fixture.expireAccessTokens();
    fixture.faults.refreshError = 'invalid_client';
    expect(await call(client, one.whoami)).toMatch(/has ended/);
    expect((await detail(member, one.id)).oauth?.client).toBeNull();
    fixture.resetFaults();
    expect(await signIn(member, one.id, 'ada')).toBe(pageOf(one.id, 'success'));
    expect(fixture.counts.registrations).toBe(2);
    expect(await call(client, one.whoami)).toBe('ada:m');
  });
});

describe('ending a sign-in', () => {
  it('ends it at the server too, for the person who removes it only', async () => {
    const one = await connector();
    await signIn(member, one.id, 'ada');
    await signIn(member2, one.id, 'bob');
    const running = await turn(member, [one.id]);
    const { status, body } = await member.call<ConnectorDetail>('DELETE', `${pathOf(one.id)}/credential`);
    expect([status, body.oauth?.status]).toEqual([200, 'signed_out']);
    expect(fixture.signIns()).toEqual(['bob']);
    expect((await audited('end_sign_in')).at(-1)).toMatchObject({ outcome: 'ok', detail: { ended: 1 } });
    expect(await call(running.client, one.whoami)).toMatch(/is not signed in to the connector/);
    expect(await deniedIn(running)).toEqual(['sign_in_required']);

    expect((await admin.fetch('DELETE', pathOf(one.id))).status).toBe(204);
    expect(fixture.signIns()).toEqual([]);
  });

  it('deletes it here when the server does not answer or offers no way', async () => {
    const one = await connector();
    await signIn(member, one.id, 'ada');
    fixture.faults.oversizedPath = '/as/revoke';
    const { body } = await member.call<ConnectorDetail>('DELETE', `${pathOf(one.id)}/credential`);
    expect(body).toMatchObject({ credential: null, oauth: { status: 'signed_out' } });
    expect((await audited('end_sign_in')).at(-1)).toMatchObject({ outcome: 'failed', detail: { failed: 1 } });
    const [stored] = await gateway.api.db.owner
      .selectFrom('secrets')
      .select(['ciphertext', 'revoked_at'])
      .where('kind', '=', 'connector.oauth_grant')
      .where('name', '=', one.name)
      .execute();
    expect(stored?.ciphertext).toHaveLength(0);
    expect(stored?.revoked_at).toBeInstanceOf(Date);
  });

  it('happens for an organization-wide sign-in, which only an admin can make', async () => {
    const one = await connector({ credentialMode: 'shared' });
    expect((await member.call('POST', `${pathOf(one.id)}/oauth/start`)).status).toBe(403);
    expect(await signIn(admin, one.id, 'team')).toBe(pageOf(one.id, 'success'));
    const { client } = await turn(member, [one.id]);
    expect(await call(client, one.whoami)).toBe('team:m');
    expect((await member.call('DELETE', `${pathOf(one.id)}/credential`)).status).toBe(403);
    await admin.call('DELETE', `${pathOf(one.id)}/credential`);
    expect(fixture.signIns()).toEqual([]);
  });

  it('happens when the person leaves the organization', async () => {
    const one = await connector();
    await signIn(member2, one.id, 'bob');
    const another = await connector();
    const pending = await visit(await start(member2, another.id), 'login=bob');
    const { id: userId } = await gateway.api.db.owner
      .selectFrom('users')
      .select('id')
      .where('email', '=', 'member2@example.test')
      .executeTakeFirstOrThrow();
    expect((await admin.fetch('DELETE', `${ORG}/members/${userId}`)).status).toBe(204);
    expect(fixture.signIns()).toEqual([]);
    // What they had started leads nowhere now.
    expect(await comeBack(member2, pending)).toBe('/?signIn=failed&reason=not_allowed');
    expect(fixture.signIns()).toEqual([]);
  });
});

it('leaves no token, code or client secret in logs, events, the audit log or any table', async () => {
  expect(issued.length).toBeGreaterThan(50);
  const lines = [...gateway.logs, ...gateway.api.logs].join('');
  const { owner } = gateway.api.db;
  const dumps = await Promise.all(
    (
      [
        'events',
        'audit_log',
        'connectors',
        'connector_credentials',
        'connector_oauth',
        'connector_oauth_states',
        'secrets',
      ] as const
    ).map((table) => owner.selectFrom(table).selectAll().execute()),
  );
  const stored = JSON.stringify(dumps);
  for (const secret of issued) {
    expect(lines.includes(secret)).toBe(false);
    expect(stored.includes(secret)).toBe(false);
  }
});
