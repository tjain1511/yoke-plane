import {
  type Approval,
  type ConnectorDetail,
  type CreatedApiToken,
  type HarnessAccountView,
  type ProviderProfileDetail,
  type Session,
  type TokenScope,
} from '@yoke/contracts';
import { gateReport } from '@yoke/testing/report';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestBrowser, until } from '../../../api/src/testing/api.ts';
import { TestEventSource } from '../../../api/src/testing/event-source.ts';
import {
  call,
  gatewayUrlOf,
  openClient,
  ORG,
  startTestGateway,
  type TestGateway,
} from '../testing/gateway.ts';
import { type MarkerServer, startMarker } from '../testing/marker.ts';

// Rollout gate 3. Whatever takes access away works at once: open streams end, and the next request and
// the next tool call of a running session are refused. Polling is off in these tests (the fallback for
// a lost notification is every 5 s in the api, every 15 s in the gateway), so the change itself has to
// do it.

/** The bound of this gate, from the moment that the administrator's request is sent. */
const WITHIN_MS = 2_000;
const SESSION_SCOPES: TokenScope[] = [
  'session.create',
  'session.read_own',
  'session.message',
  'session.end',
  'connector.use',
];
const TOKEN = 'synthetic-revocation-team';

const report = gateReport('Gate 3: time from the request that revokes to its effect');
let marker: MarkerServer;
let gateway: TestGateway;
let admin: TestBrowser;
const cleanups: (() => unknown)[] = [];

beforeAll(async () => {
  marker = await startMarker({ serverId: 'srv', auth: true });
  await marker.setTokens({ [TOKEN]: 'team' });
});
// Each case changes members, settings or profiles, so each has its own organization.
beforeEach(async () => {
  gateway = await startTestGateway();
  admin = await gateway.api.browser('admin@example.test');
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  gateway.app.server.closeAllConnections();
  await gateway.close();
});
afterAll(async () => {
  await marker.stop();
  report.print();
});

/** Does something, and measures how long each of its effects takes. None may take too long. */
async function measure(
  what: string,
  revoke: () => Promise<{ status: number; body: unknown }>,
  effects: Record<string, () => boolean | Promise<boolean>>,
): Promise<void> {
  const before = performance.now();
  const { status, body } = await revoke();
  expect(status, `${what}: ${JSON.stringify(body)}`).toBeLessThan(300);
  await Promise.all(
    Object.entries(effects).map(async ([effect, happened]) => {
      await until(happened, `${what}: ${effect}`, WITHIN_MS).catch((error: unknown) => {
        throw new Error(`${what}: not within ${String(WITHIN_MS)} ms: ${effect}`, { cause: error });
      });
      const took = performance.now() - before;
      report.add(`${what} | ${effect} | ${took.toFixed(0)} ms`);
      expect(took, `${what}: ${effect}`).toBeLessThan(WITHIN_MS);
    }),
  );
}

async function connector(): Promise<ConnectorDetail> {
  const created = await gateway.addConnector(admin, {
    name: 'team',
    displayName: 'Team',
    scope: 'organization',
    transport: 'http',
    url: marker.url,
    auth: 'bearer_token',
    credentialMode: 'shared',
    policy: { defaultEffect: 'allow', allowReadOnly: false, locked: false },
  });
  return gateway.setCredential(admin, created.id, TOKEN);
}

/** A session in the middle of a turn: its owner watches, and its agent calls tools and listens. */
async function working(browser: TestBrowser) {
  const { id: connectorId } = await connector();
  const turn = await gateway.startTurn(browser, [connectorId]);
  cleanups.push(() => {
    turn.runtime.drop();
  });
  const client = await openClient(turn);
  cleanups.push(() => client.close());
  const use = () => call(client, 'team__whoami_marker').catch((error: unknown) => `REFUSED ${String(error)}`);
  expect(await use()).toBe('srv:team:m');
  const stream = await watch(browser, turn.session.id);
  const agent = await listen(gatewayUrlOf(turn));
  return { ...turn, connectorId, stream, agent, use };
}
async function watch(browser: TestBrowser, sessionId: string): Promise<TestEventSource> {
  const stream = await TestEventSource.open(browser, sessionId);
  cleanups.push(() => {
    stream.close();
  });
  await stream.waitFor('snapshot');
  return stream;
}
/** The stream on which an agent hears that its tools changed. */
async function listen(url: string): Promise<{ ended: boolean }> {
  const abort = new AbortController();
  cleanups.push(() => {
    abort.abort();
  });
  const response = await fetch(url, { headers: { accept: 'text/event-stream' }, signal: abort.signal });
  expect(response.status).toBe(200);
  const state = { ended: false };
  void response
    .text()
    .catch(() => undefined)
    .finally(() => (state.ended = true));
  return state;
}
const refused = (result: string) => !result.startsWith('srv:');
const answers = async (browser: TestBrowser, path: string, status: number) =>
  (await browser.get(path)).status === status;
const start = (browser: TestBrowser, extra: object = {}) =>
  browser.post<Session & { error?: { code: string } }>(`${ORG}/sessions`, {
    projectId: gateway.api.acme.projectId,
    harness: 'fake',
    ...extra,
  });
/** What ends a session's machine: the worker does it, from this job. */
const isEnding = async ({ id }: Session) => {
  const { owner } = gateway.api.db;
  const session = await owner
    .selectFrom('sessions')
    .select('status')
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  const jobs = await owner.selectFrom('jobs').select('payload').where('kind', '=', 'vm.destroy').execute();
  return session.status === 'archived' && jobs.length === 1;
};
const set = (change: object) =>
  admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes: [change] });

describe('gate 3: access revocation', () => {
  it('removing a member', async () => {
    const member = await gateway.api.browser('member@example.test');
    const own = await member.post<CreatedApiToken>('/api/v1/me/tokens', {
      name: 'Mine',
      organizationId: gateway.api.acme.organizationId,
      scopes: ['session.read_own'],
    });
    expect(own.status).toBe(201);
    const program = gateway.api.program(own.body.token);
    const { session, stream, agent, use } = await working(member);
    const programStream = await watch(program, session.id);
    const bystander = await watch(admin, session.id);

    await measure('removing a member', () => admin.call('DELETE', `${ORG}/members/${session.ownerUserId}`), {
      'their event stream ends': () => stream.ended,
      'the event stream of their API token ends': () => programStream.ended,
      'their next request is refused': () => answers(member, `${ORG}/sessions`, 404),
      'the next request of their API token is refused': () => answers(program, `${ORG}/sessions`, 401),
      'the next tool call of their session is refused': async () => refused(await use()),
      "their agent's stream ends": () => agent.ended,
      'their sessions are ended': () => isEnding(session),
    });
    expect(bystander.ended).toBe(false);
  });

  it('lowering a role', async () => {
    const member = await gateway.api.browser('member@example.test');
    const second = await gateway.api.browser('member2@example.test');
    const secondId = (await second.get<{ user: { id: string } }>('/api/v1/me')).body.user.id;
    const roleOf = (userId: string, role: string) =>
      admin.call('PATCH', `${ORG}/members/${userId}`, { role });
    expect((await roleOf(secondId, 'admin')).status).toBe(200);
    const { session, agent, use } = await working(member);
    const others = await watch(second, session.id);

    await measure('admin to member', () => roleOf(secondId, 'member'), {
      "the event stream of another person's session ends": () => others.ended,
      'the next request for it is refused': () => answers(second, `${ORG}/sessions/${session.id}`, 404),
    });
    await measure('member to viewer', () => roleOf(session.ownerUserId, 'viewer'), {
      'the next message is refused': async () =>
        (await member.post(`${ORG}/sessions/${session.id}/messages`, { body: 'more' })).status === 403,
      'the next tool call of their session is refused': async () => refused(await use()),
      "their agent's stream ends": () => agent.ended,
    });
  });

  it('revoking a service token', async () => {
    const created = await admin.post<CreatedApiToken>(`${ORG}/tokens`, {
      name: 'Program',
      role: 'member',
      scopes: SESSION_SCOPES,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const program = gateway.api.program(created.body.token);
    const { session, stream, agent, use } = await working(program);
    // A stream of a session that does not end, and so says nothing by itself.
    const idle = await gateway.api.createSession(program);
    await program.call('POST', `${ORG}/sessions/${idle.id}/end`);
    const quiet = await watch(program, idle.id);

    await measure(
      'revoking a service token',
      () => admin.call('DELETE', `${ORG}/tokens/${created.body.id}`),
      {
        'its event stream ends': () => stream.ended,
        'its event stream of an ended session ends': () => quiet.ended,
        'its next request is refused': () => answers(program, `${ORG}/sessions`, 401),
        'the next tool call of its session is refused': async () => refused(await use()),
        "its agent's stream ends": () => agent.ended,
        'its sessions are ended': () => isEnding(session),
      },
    );
  });

  it('revoking a personal token', async () => {
    const member = await gateway.api.browser('member@example.test');
    const created = await member.post<CreatedApiToken>('/api/v1/me/tokens', {
      name: 'Mine',
      organizationId: gateway.api.acme.organizationId,
      scopes: ['session.read_own'],
    });
    const program = gateway.api.program(created.body.token);
    const session = await gateway.api.createSession(member);
    const stream = await watch(program, session.id);
    const browserStream = await watch(member, session.id);
    await measure(
      'revoking a personal token',
      () => member.call('DELETE', `/api/v1/me/tokens/${created.body.id}`),
      {
        'its event stream ends': () => stream.ended,
        'its next request is refused': () => answers(program, `${ORG}/sessions`, 401),
      },
    );
    // The person keeps their session and goes on.
    expect(browserStream.ended).toBe(false);
    expect((await member.get<Session>(`${ORG}/sessions/${session.id}`)).body.status).toBe('open');
  });

  it('ending a web session', async () => {
    const member = await gateway.api.browser('member@example.test');
    const elsewhere = await gateway.api.browser('member@example.test');
    const session = await gateway.api.createSession(member);
    const stream = await watch(member, session.id);
    const other = await watch(elsewhere, session.id);
    await measure('ending a web session', () => member.call('POST', '/auth/logout'), {
      'its event stream ends': () => stream.ended,
      'its next request is refused': () => answers(member, `${ORG}/sessions`, 401),
    });
    expect(other.ended).toBe(false);
  });

  it('disabling a connector, and removing its credential', async () => {
    const { connectorId, use } = await working(await gateway.api.browser('member@example.test'));
    const path = `${ORG}/connectors/${connectorId}`;
    await measure('disabling a connector', () => admin.call('PATCH', path, { status: 'disabled' }), {
      'the next tool call is refused': async () => (await use()).includes('is disabled'),
    });
    expect((await admin.call('PATCH', path, { status: 'active' })).status).toBe(200);
    expect(await use()).toBe('srv:team:m');
    await measure('removing a connector credential', () => admin.call('DELETE', `${path}/credential`), {
      'the next tool call is refused': async () => (await use()).includes('no credential'),
    });
  });

  it('locking a tool that was allowed for a session, in the mode auto', async () => {
    const member = await gateway.api.browser('member@example.test');
    const { id } = await connector();
    const path = `${ORG}/connectors/${id}`;
    const policy = { defaultEffect: 'ask', allowReadOnly: false, locked: false };
    expect((await admin.call('PATCH', path, { policy })).status).toBe(200);
    const turn = await gateway.startTurn(member, [id], 'auto');
    cleanups.push(() => {
      turn.runtime.drop();
    });
    const client = await openClient(turn);
    cleanups.push(() => client.close());
    const use = () => call(client, 'team__whoami_marker');
    const approvals = `${ORG}/sessions/${turn.session.id}/approvals`;
    const questions = async () => (await member.get<{ items: Approval[] }>(approvals)).body.items;

    const first = use();
    const question = await until(async () => (await questions())[0], 'the question');
    const answer = { decision: 'allow', remember: 'session' };
    expect((await member.post(`${approvals}/${question.id}`, answer)).status).toBe(200);
    expect(await first).toBe('srv:team:m');
    expect(await use()).toBe('srv:team:m');

    const before = await marker.calls();
    const rule = { level: 'connector', tool: 'whoami_marker', effect: 'ask', locked: true };
    let next: Promise<string> | undefined;
    await measure('locking a tool', () => admin.call('PUT', `${path}/tool-rules`, rule), {
      'the next tool call asks again': async () => {
        next ??= use();
        return (await questions()).length === 1;
      },
    });
    expect(await marker.calls()).toBe(before);
    const [again] = await questions();
    await member.post(`${approvals}/${again?.id ?? ''}`, { decision: 'deny' });
    expect(await next).toMatch(/declined/);
  });

  it('revoking a harness account', async () => {
    const { body: account } = await admin.post<HarnessAccountView>(`${ORG}/harness-accounts`, {
      harness: 'fake',
      mode: 'api_key',
      label: 'Team',
      scope: 'organization',
      credential: 'synthetic-revoked-harness-key',
    });
    const member = await gateway.api.browser('member@example.test');
    const withAccount = { harnessAccountId: account.id };
    const { body: session } = await start(member, withAccount);
    await measure(
      'revoking a harness account',
      () => admin.call('DELETE', `${ORG}/harness-accounts/${account.id}`),
      {
        'the next session with it is refused': async () => (await start(member, withAccount)).status >= 400,
      },
    );
    // That the next turn fails is in harness-accounts.integration.test.ts. The secret itself is gone.
    expect(session.harnessAccountId).toBe(account.id);
    const secrets = await gateway.api.db.owner.selectFrom('secrets').selectAll().execute();
    expect(secrets.map(({ revoked_at }) => revoked_at !== null)).toEqual([true]);
  });

  it('disabling a provider profile', async () => {
    const member = await gateway.api.browser('member@example.test');
    const profiles = await admin.get<{ items: ProviderProfileDetail[] }>(`${ORG}/provider-profiles`);
    const [profile] = profiles.body.items;
    expect((await start(member)).status).toBe(201);
    await measure(
      'disabling a provider profile',
      () => admin.post(`${ORG}/provider-profiles/${profile?.id ?? ''}/disable`, {}),
      { 'the next session on it is refused': async () => (await start(member)).status === 422 },
    );
  });

  it('turning off what a locked setting allows', async () => {
    const { api } = gateway;
    const created = await admin.post<CreatedApiToken>(`${ORG}/tokens`, {
      name: 'Program',
      role: 'member',
      scopes: SESSION_SCOPES,
    });
    const program = api.program(created.body.token);
    const session = await api.createSession(program);
    const stream = await watch(program, session.id);
    const member = await api.browser('member@example.test');
    const own = await api.createSession(member);
    await measure(
      'locking API tokens off',
      () => set({ key: 'api.tokensEnabled', value: false, locked: true }),
      {
        'the event stream of a token ends': () => stream.ended,
        'the next request of a token is refused': () => answers(program, `${ORG}/sessions`, 401),
      },
    );
    await measure('turning a harness off', () => set({ key: 'harness.enabled', value: [] }), {
      'the next session with it is refused': async () => (await start(member)).status === 422,
      'the next message to it is refused': async () =>
        (await member.post(`${ORG}/sessions/${own.id}/messages`, { body: 'more' })).status === 422,
    });
  });

  it('does it within seconds also when the notification is lost', async () => {
    // As above, with polling as in production and nobody who notifies.
    const api = await startTestApi({ timings: { pollMs: 5_000 } });
    try {
      const member = await api.browser('member@example.test');
      const session = await api.createSession(member);
      const stream = await watch(member, session.id);
      const before = performance.now();
      await api.db.owner.updateTable('web_sessions').set({ revoked_at: api.clock.now() }).execute();
      await until(() => stream.ended, 'the stream to end', 10_000);
      const took = performance.now() - before;
      report.add(`without the notification | an event stream ends | ${took.toFixed(0)} ms`);
      expect(took).toBeLessThan(7_000);
    } finally {
      await api.close();
    }
  });
});
