import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile, rm, mkdtemp } from 'node:fs/promises';
import { createServer, type IncomingMessage, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeAdapters } from '@yoke/compute-adapters';
import { API_KEY, FakeDaytona } from '@yoke/compute-adapters/testing/daytona';
import {
  type AccessGrant,
  type AccessOpened,
  type Attachment,
  type ConnectorDetail,
  type ConnectorHarnessSignInStart,
  type CreatedApiToken,
  type GitAccountView,
  type RepositoryOperation,
  type HarnessAccountView,
  type ProviderProfileDetail,
  type SecretSourceView,
  type Session,
  TokenScope,
  type WebhookAccepted,
  type WebhookEndpointView,
  type SshOpened,
} from '@yoke/contracts';
import { withTenant } from '@yoke/db';
import { dumpDatabase } from '@yoke/db/testing';
import { systemClock } from '@yoke/domain';
import { OAuthMcpServer } from '@yoke/harness-adapters/testing/oauth-mcp';
import { createSecretStore, rewrapAll, signBody } from '@yoke/secrets';
import { testKey, testKeyring } from '@yoke/secrets/testing';
import { type GitHostFixture, startGitHostFixture } from '@yoke/testing/git-host';
import { pngImage } from '@yoke/testing/images';
import { findLeaks } from '@yoke/testing/leaks';
import { type FakeAwsSso, startFakeAwsSso } from '@yoke/testing/aws-sso';
import { type FakeSts, startFakeSts } from '@yoke/testing/sts';
import { WebSocket } from 'undici';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer as buildSignIn } from '../../../sign-in/src/server.ts';
import { type TestBrowser, until } from '../../../api/src/testing/api.ts';
import { TestEventSource } from '../../../api/src/testing/event-source.ts';
import { pathOf, resourceIds } from '../../../api/src/testing/resources.ts';
import { startTestGateway, type TestGateway } from '../../../gateway/src/testing/gateway.ts';
import { type MarkerServer, startMarker } from '../../../gateway/src/testing/marker.ts';
import { storedCredentials } from '../controller/credentials.ts';
import type { ControllerDeps } from '../controller/deps.ts';
import { createEventSender } from '../events/send.ts';
import { createLogger } from '../logging.ts';
import { readMetrics } from '../metrics.ts';
import { startWorker, type Worker } from '../worker.ts';

// Rollout gate 2. All four services as they run in production: the api, the worker with a real runtime
// process on the local provider, and the gateway in front of a connector. One of every kind of secret
// is stored and used. Then nothing that any of them wrote down or answers may hold one.

const ORG = '/api/v1/orgs/acme';
/** What the routes with these endings cannot do without. */
const QUERIES = [
  ['/branches', '?repository=acme/web'],
  ['/workspace/file', '?path=outputs/report.md'],
  ['/previews/open', '?path=outputs/report.html'],
  ['/plugins/:pluginId/file', '?path=commands/go.md'],
] as const;
/** What the owner gets from the routes with these endings, where it is not always 200. */
const EXPECTED: readonly (readonly [string, readonly number[]])[] = [
  // Only there while the machine of the session is.
  ['/workspace/file', [200, 422]],
  ['/processes', [200, 422]],
  // No command of these sessions is in the background. The runtime has its own tests for what one writes.
  ['/activities/:activityId/output', [404]],
  ['/previews/open', [303]],
];
/** With characters that every encoding writes in another way. */
const synthetic = (what: string) => `synthetic-${what}-${randomUUID()}-"&+/=%\\`;

/** What people hand over, by what it is. */
const SECRETS = {
  'harness credential': synthetic('harness'),
  'rotated harness credential': synthetic('harness-new'),
  'connector credential': synthetic('connector'),
  'own connector credential': synthetic('own-connector'),
  'webhook secret': synthetic('webhook'),
  'rotated webhook secret': synthetic('webhook-new'),
  'subscription secret': synthetic('subscription'),
  'value of a secret source': synthetic('source'),
  'key of an AWS user': synthetic('aws-user'),
  'provider credential': API_KEY,
  'refused provider credential': synthetic('provider'),
  'mistyped credential': synthetic('mistyped'),
  'secret of a GitHub App': synthetic('git-app'),
};
/** Those that were made on the way: tokens, cookies. */
const issued: Record<string, string> = {};

let gateway: TestGateway;
let sts: FakeSts;
let sso: FakeAwsSso;
let portalSource = '';
let marker: MarkerServer;
/** One that only the harness connects to, and the service that signs in to it. */
const closed = new OAuthMcpServer();
let signIn: ReturnType<typeof buildSignIn>;
const signInLogs: string[] = [];
let gitHost: GitHostFixture;
let repositorySession = '';
let daytona: FakeDaytona;
let receiver: ReturnType<typeof createServer>;
let received = '';
let worker: Worker;
let baseDir: string;
let admin: TestBrowser;
let member: TestBrowser;
const workerLogs: string[] = [];
const runtimeLogs: string[] = [];
const kek = { old: testKey('old'), new: testKey('new') };
const sessions: string[] = [];

async function ask<T>(browser: TestBrowser, method: string, path: string, body?: object): Promise<T> {
  const answer = await browser.call<T>(method, `${ORG}${path}`, body, { 'idempotency-key': randomUUID() });
  if (answer.status >= 400) throw new Error(`${method} ${path}: ${JSON.stringify(answer)}`);
  return answer.body;
}
/** Waits for a session's turns to end, and returns how they did. */
const settled = (sessionId: string, turns = 1) =>
  until(
    async () => {
      const rows = await gateway.api.db.owner
        .selectFrom('turns')
        .select(['status', 'error'])
        .where('session_id', '=', sessionId)
        .orderBy('id')
        .execute();
      const over = rows.every(({ status }) => ['completed', 'failed', 'interrupted'].includes(status));
      return over && rows.length === turns && rows;
    },
    `${String(turns)} turns to end`,
    20_000,
  );
/** The logs of the runtimes are on their machines, which go away. */
async function collectRuntimeLogs() {
  for (const directory of await readdir(baseDir)) {
    runtimeLogs.push(await readFile(join(baseDir, directory, 'runtime.log'), 'utf8').catch(() => ''));
  }
}

beforeAll(async () => {
  baseDir = await mkdtemp(join(tmpdir(), 'yoke-gate-'));
  marker = await startMarker({ serverId: 'srv', auth: true });
  await marker.setTokens({
    [SECRETS['connector credential']]: 'team',
    [SECRETS['own connector credential']]: 'own',
  });
  daytona = await FakeDaytona.start();
  const serviceToken = 'synthetic-sign-in-token';
  issued['token of the sign-in service'] = serviceToken;
  signIn = buildSignIn({
    token: serviceToken,
    logger: { level: 'trace', stream: { write: (line: string) => signInLogs.push(line) } },
    options: { allowPrivate: true },
  });
  const signInUrl = await signIn.listen({ host: '127.0.0.1', port: 0 });
  gitHost = await startGitHostFixture();
  sts = await startFakeSts();
  sso = await startFakeAwsSso();
  gitHost.addPerson('ada');
  const files = { 'README.md': 'The web shop' };
  await gitHost.addRepository({ fullName: 'acme/web', private: true, files, writers: ['ada'] });
  receiver = createServer((request, response) => {
    received += JSON.stringify(request.headers);
    request.on('data', (chunk) => (received += String(chunk)));
    request.on('end', () => response.writeHead(204).end());
  }).listen(0, '127.0.0.1');
  await once(receiver, 'listening');

  const adapterFor = computeAdapters({
    local: { baseDir },
    daytona: { platformId: 'gate' },
    machineAddresses: { YOKE_CONTROL_PLANE_URL: 'https://yoke.example.com' },
  });
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port: sshPort } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  gateway = await startTestGateway({
    kek: kek.old,
    apiEnv: {
      YOKE_GITHUB_URL: gitHost.url,
      YOKE_STS_ENDPOINT: sts.url,
      YOKE_AWS_SSO_ENDPOINT: sso.url,
      YOKE_SSH_URL: `ssh://ssh.example.test:${String(sshPort)}`,
      YOKE_SSH_PORT: String(sshPort),
      YOKE_SIGN_IN_URL: signInUrl,
      YOKE_SIGN_IN_TOKEN: serviceToken,
    },
    computeAdapterFor: adapterFor,
  });
  const { api } = gateway;
  const log = createLogger('trace', { write: (line: string) => workerLogs.push(line) });
  const keyring = testKeyring(kek.old);
  const secrets = createSecretStore({ keyring, clock: systemClock });
  const { app: db } = api.db;
  const deps: ControllerDeps = {
    db,
    clock: systemClock,
    log,
    adapterFor,
    startedAt: new Date(),
    credentials: storedCredentials({ db, secrets, clock: systemClock, cacheSeconds: 0 }),
    secrets,
    keyring,
    sendEvent: createEventSender({ allowPrivate: true, timeoutMs: 5_000 }),
    settings: {
      controlPlaneUrl: api.url,
      runtimeVersion: 'gate',
      bootTimeoutSeconds: 60,
      runtimeSilenceSeconds: 60,
      reconcileGraceSeconds: 30,
      cleanupAlertSeconds: 300,
      allowProcessIsolation: true,
    },
  };
  worker = startWorker({
    deps,
    databaseUrl: api.db.appUrl,
    jobs: { concurrency: 5, deliveryConcurrency: 5, leaseSeconds: 60, pollSeconds: 1 },
    clockIntervalSeconds: 1,
    reconcileIntervalSeconds: 1,
  });

  // An owner sees the most.
  await api.db.owner
    .updateTable('memberships')
    .set({ role: 'owner' })
    .where('organization_id', '=', api.acme.organizationId)
    .where('user_id', '=', api.acme.userId)
    .execute();
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
  issued['web session'] = admin.cookie.replace('yoke_session=', '');
}, 60_000);

afterAll(async () => {
  await worker.stop();
  await gateway.close();
  await marker.stop();
  await signIn.close();
  closed.stop();
  await daytona.close();
  await gitHost.close();
  await sts.close();
  await sso.close();
  receiver.close();
  receiver.closeAllConnections();
  await rm(baseDir, { recursive: true, force: true });
});

describe('gate 2: secret handling', { timeout: 60_000 }, () => {
  it('uses one of every kind of secret in sessions that run to the end', async () => {
    const { api } = gateway;
    const { projectId } = api.acme;

    const account = await ask<HarnessAccountView>(admin, 'POST', '/harness-accounts', {
      harness: 'fake',
      mode: 'api_key',
      label: 'Team',
      scope: 'organization',
      credential: SECRETS['harness credential'],
    });
    const connect = async (name: string, credentialMode: string) =>
      ask<ConnectorDetail>(admin, 'POST', '/connectors', {
        name,
        displayName: name,
        scope: 'organization',
        transport: 'http',
        url: marker.url,
        auth: 'bearer_token',
        credentialMode,
        policy: { defaultEffect: 'allow', allowReadOnly: false, locked: false },
      });
    const team = await connect('team', 'shared');
    const own = await connect('own', 'per_user');
    const credential = (id: string, value: string) =>
      ask(admin, 'PUT', `/connectors/${id}/credential`, { credential: value });
    await credential(team.id, SECRETS['connector credential']);
    await credential(own.id, SECRETS['own connector credential']);
    await ask(admin, 'PUT', '/settings', {
      scope: 'organization',
      changes: [{ key: 'connector.allowHarness', value: true }],
    });
    const designs = await ask<ConnectorDetail>(admin, 'POST', '/connectors', {
      ...{ name: 'designs', displayName: 'Designs', scope: 'organization', transport: 'http' },
      ...{ url: await closed.start(), auth: 'oauth', credentialMode: 'per_user', harnesses: ['fake'] },
      policy: { defaultEffect: 'allow', allowReadOnly: false, locked: false },
    });
    const signInPath = `/connectors/${designs.id}/harness-sign-ins`;
    const signing = await ask<ConnectorHarnessSignInStart>(admin, 'POST', signInPath, { harness: 'fake' });
    const returnAddress = await closed.agree(signing.authorizationUrl);
    await ask(admin, 'POST', `${signInPath}/${signing.id}`, { returnAddress });
    const connectorIds = [team.id, own.id, designs.id];
    // So that the session gets another access while it runs.
    closed.expire();

    const source = await ask<SecretSourceView>(admin, 'POST', '/secret-sources', {
      name: 'Database',
      config: { kind: 'static' },
      credential: { value: SECRETS['value of a secret source'] },
    });
    await ask(admin, 'POST', '/secret-bindings', {
      sourceId: source.id,
      mode: 'always',
      delivery: { type: 'environment', variables: { DB_PASSWORD: 'value' } },
    });
    // One with a stored key, and one that shows AWS an identity token.
    const role = { kind: 'aws_role', region: 'eu-west-1', roleArn: 'arn:aws:iam::111122223333:role/agents' };
    const keys = { accessKeyId: 'AKIASYNTHETIC', secretAccessKey: SECRETS['key of an AWS user'] };
    const { id: stored } = await ask<SecretSourceView>(admin, 'POST', '/secret-sources', {
      name: 'Reports',
      config: role,
      credential: keys,
    });
    const variables = { REPORTS_KEY: 'AWS_SECRET_ACCESS_KEY' };
    await ask(admin, 'POST', '/secret-bindings', {
      sourceId: stored,
      mode: 'always',
      delivery: { type: 'environment', variables },
    });
    const { id: trusted } = await ask<SecretSourceView>(admin, 'POST', '/secret-sources', {
      name: 'Agents',
      config: { ...role, auth: 'web_identity' },
    });
    await ask(admin, 'POST', '/secret-bindings', {
      sourceId: trusted,
      mode: 'always',
      delivery: { type: 'aws_container' },
    });
    // One that a person signs in to at AWS.
    const portal = {
      ...{ kind: 'aws_sso', startUrl: 'https://example.awsapps.com/start' },
      ...{ ssoRegion: 'eu-west-1', region: 'eu-west-1' },
    };
    ({ id: portalSource } = await ask<SecretSourceView>(admin, 'POST', '/secret-sources', {
      name: 'Portal',
      config: portal,
    }));
    const signIn = `/secret-sources/${portalSource}/aws-sign-in`;
    await ask(admin, 'POST', signIn);
    sso.decision = 'confirms';
    api.clock.advance(2);
    const confirmed = await ask<SecretSourceView>(admin, 'POST', `${signIn}/check`);
    expect(confirmed.signIn?.status).toBe('signed_in');
    await ask(admin, 'PUT', `/secret-sources/${portalSource}/configuration`, {
      config: { ...portal, accountId: '111122223333', roleName: 'Deploy' },
    });
    await ask(admin, 'POST', '/secret-bindings', {
      sourceId: portalSource,
      mode: 'always',
      delivery: { type: 'environment', variables: { PORTAL_KEY: 'AWS_SECRET_ACCESS_KEY' } },
    });

    // The provider's key is used by the api, to check the profile, and by the worker's reconciler.
    const profile = async (name: string, apiKey: string) => {
      const input = { kind: 'daytona', name, credentials: { apiKey } };
      const { id } = await ask<ProviderProfileDetail>(admin, 'POST', '/provider-profiles', input);
      const config = JSON.stringify({ baseUrl: daytona.url });
      await api.db.owner
        .updateTable('provider_profile_versions')
        .set({ config })
        .where('profile_id', '=', id)
        .execute();
      return ask<ProviderProfileDetail>(admin, 'POST', `/provider-profiles/${id}/validate`, {});
    };
    const accepted = await profile('Cloud', SECRETS['provider credential']);
    expect(accepted.validation.state).toBe('valid');
    const refused = await profile('Wrong key', SECRETS['refused provider credential']);
    expect(refused.validation.state).toBe('invalid');

    const receiverUrl = `http://127.0.0.1:${String((receiver.address() as AddressInfo).port)}/`;
    await ask(admin, 'POST', '/subscriptions', {
      name: 'Everything',
      url: receiverUrl,
      eventTypes: ['session.created', 'turn.completed', 'turn.failed', 'machine.status'],
      includeContent: true,
      secret: SECRETS['subscription secret'],
    });
    const endpoint = await ask<WebhookEndpointView>(admin, 'POST', '/webhooks', {
      name: 'Hook',
      projectId,
      harness: 'fake',
      harnessAccountId: account.id,
      connectorIds: [team.id],
      promptTemplate: '{{script}}',
      storePayloadExcerpt: true,
      secret: SECRETS['webhook secret'],
    });
    const token = await ask<CreatedApiToken>(admin, 'POST', '/tokens', {
      name: 'Program',
      role: 'member',
      scopes: TokenScope.options.filter(
        (scope) => !['audit.read', 'usage.read', 'session.read_all', 'session.delete_all'].includes(scope),
      ),
    });
    issued['api token'] = token.token;

    // A person's session: every secret of a turn is used in it.
    const script = [
      '/fingerprint DB_PASSWORD',
      '/env FAKE_API_KEY',
      '/refresh DB_PASSWORD',
      '/write $YOKE_OUTPUTS/report.md Done',
      '/tool yoke team__whoami_marker {"marker":"a"}',
      '/tool yoke own__whoami_marker {"marker":"b"}',
      '/tool yoke own__no_such_tool {}',
      '/tool designs stamp {"text":"c"}',
    ].join('\n');
    const start = { projectId, harness: 'fake', harnessAccountId: account.id };
    const first = await ask<Session>(admin, 'POST', '/sessions', {
      ...start,
      connectorIds,
      firstMessage: script,
    });
    sessions.push(first.id);
    expect(await settled(first.id)).toEqual([{ status: 'completed', error: null }]);
    const said = (await dumpDatabase(api.db.owner))['events']?.join('\n');
    expect(said).toContain('srv:team:a');
    expect(said).toContain('srv:own:b');
    expect(said).toContain('signed-in:');
    expect(closed.log).toContain('refresh');
    closed.issued.forEach((value, index) => {
      issued[`sign-in of a harness ${String(index)}`] = value;
    });
    expect(said).toContain(
      createHash('sha256').update(SECRETS['value of a secret source']).digest('hex').slice(0, 8),
    );
    expect(said).not.toContain('unset');
    expect(await marker.calls()).toBe(2);
    sts.issued.forEach((keys, index) => {
      issued[`AWS key ${String(index)}`] = keys.secretAccessKey;
      issued[`AWS session token ${String(index)}`] = keys.sessionToken;
    });
    expect(sso.requests.some((request) => request.startsWith('GET /federation/credentials'))).toBe(true);
    sso.issued.forEach((value, index) => {
      issued[`Identity Center ${String(index)}`] = value;
    });
    const assumed = sts.requests.find((request) => request['WebIdentityToken'] !== undefined);
    // The signature, which makes a token out of what everybody may know.
    issued['identity token'] = assumed?.['WebIdentityToken']?.split('.')[2] ?? '';

    // One in a private repository. git gets the token on the machine.
    issued['git token'] = gitHost.addPersonalToken({ login: 'ada' });
    await ask(admin, 'PUT', '/git/apps/github', {
      slug: 'yoke',
      clientId: 'Iv1.yoke',
      clientSecret: SECRETS['secret of a GitHub App'],
    });
    await ask<GitAccountView>(admin, 'POST', '/git/accounts', { token: issued['git token'] });
    const cloned = await ask<Session>(admin, 'POST', '/sessions', {
      ...start,
      repository: { fullName: 'acme/web' },
      firstMessage: '/write notes.md x',
    });
    sessions.push(cloned.id);
    repositorySession = cloned.id;
    expect(await settled(cloned.id)).toEqual([{ status: 'completed', error: null }]);
    expect(gitHost.gitRequests).toContain('ada git-upload-pack acme/web');
    // A person commits, pushes and opens a pull request with it.
    const work = `/sessions/${cloned.id}/repository`;
    for (const action of [{ kind: 'commit', message: 'Notes' }, { kind: 'push' }]) {
      const { id } = await ask<RepositoryOperation>(admin, 'POST', `${work}/operations`, action);
      const outcome = await until(
        async () =>
          (await ask<RepositoryOperation>(admin, 'GET', `${work}/operations/${id}`)).outcome ?? undefined,
        `the machine to ${action.kind}`,
      );
      expect(outcome).toMatchObject({ ok: true });
    }
    await ask(admin, 'POST', `${work}/pull-request`, { title: 'Notes', body: '' });
    expect(gitHost.pullRequests('acme/web')).toHaveLength(1);

    // A terminal on the machine of the first, which the address of a WebSocket opens.
    const access = await ask<AccessOpened>(admin, 'POST', `/sessions/${first.id}/access`, {
      kind: 'terminal',
    });
    issued['access ticket'] = access.ticket;
    const terminal = new WebSocket(
      `${api.url.replace('http', 'ws')}${access.streamPath}?ticket=${access.ticket}`,
      { headers: { ...admin.credentials, origin: 'http://127.0.0.1:5173' } },
    );
    let shown = '';
    terminal.addEventListener('message', ({ data }) => (shown += String(data)));
    await until(() => shown.includes('"ready"'), 'the terminal');
    terminal.close();

    // A name that logs in with SSH, for as long as its grant lasts.
    const ssh = await ask<SshOpened>(admin, 'POST', `/sessions/${first.id}/ssh`);
    issued['ssh name'] = ssh.username;
    expect(ssh.username).toMatch(/^y-[a-z2-7]{32}$/);

    // A page of a port, whose address has a ticket that becomes a cookie.
    const pages = `/sessions/${first.id}/pages`;
    const page = await ask<AccessGrant>(admin, 'POST', pages, { port: 9 });
    const name = new URL(page.address ?? '').hostname.split('.')[0] ?? '';
    const link = await admin.fetch('GET', `/api/v1/pages/${name}`);
    const { host, pathname, search, searchParams } = new URL(link.headers.get('location') ?? '');
    const asked = httpRequest(`${api.url}${pathname}${search}`, { headers: { host } }).end();
    const [entered] = (await once(asked, 'response')) as [IncomingMessage];
    entered.resume();
    expect(entered.statusCode).toBe(303);
    issued['page ticket'] = searchParams.get('ticket') ?? '';
    expect(issued['page ticket']).not.toBe('');
    issued['page cookie'] = /^yoke_page=([^;]+)/.exec(entered.headers['set-cookie']?.[0] ?? '')?.[1] ?? '';
    expect(issued['page cookie']).not.toBe('');

    // A webhook's, and a program's with the same idempotency key twice.
    const body = JSON.stringify({ script: '/tool yoke team__whoami_marker {"marker":"c"}' });
    const deliver = async (secret: string) => {
      const headers = {
        'content-type': 'application/json',
        'yoke-signature': signBody(secret, body, api.clock.now()),
        'yoke-delivery-id': randomUUID(),
      };
      const answer = await fetch(`${api.url}${endpoint.path}`, { method: 'POST', headers, body });
      expect(answer.status).toBe(202);
      const { sessionId } = (await answer.json()) as WebhookAccepted;
      sessions.push(sessionId);
      return settled(sessionId);
    };
    expect(await deliver(SECRETS['webhook secret'])).toEqual([{ status: 'completed', error: null }]);
    await ask(admin, 'POST', `/webhooks/${endpoint.id}/rotate-secret`, {
      secret: SECRETS['rotated webhook secret'],
    });
    await deliver(SECRETS['rotated webhook secret']);

    await ask(admin, 'POST', `/harness-accounts/${account.id}/rotate`, {
      credential: SECRETS['rotated harness credential'],
    });
    const program = api.program(token.token);
    const input = { ...start, firstMessage: '/fail on purpose', title: 'Program' };
    const second = await program.post<Session>(`${ORG}/sessions`, input, 'same');
    expect(second.status).toBe(201);
    expect((await program.post<Session>(`${ORG}/sessions`, input, 'same')).body.id).toBe(second.body.id);
    sessions.push(second.body.id);
    expect(await settled(second.body.id)).toEqual([{ status: 'failed', error: 'on purpose' }]);
  });

  // Not about secrets, but this is the test in which all services work together.
  it('writes the ID of the request in what every service logs about its turn', async () => {
    const { api, logs: gatewayLogs } = gateway;
    const [sessionId = ''] = sessions;
    const { organizationId } = api.acme;
    const turn = await api.db.owner
      .selectFrom('turns')
      .select(['id', 'request_id'])
      .where('session_id', '=', sessionId)
      .executeTakeFirstOrThrow();
    const requestId = turn.request_id;
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    await collectRuntimeLogs();
    const linesOf = (lines: string[]) =>
      lines
        .flatMap((text) => text.split('\n'))
        .filter((line) => line.startsWith('{') && line.includes(`"requestId":"${requestId ?? ''}"`))
        .map((line) => JSON.parse(line) as Record<string, unknown>);

    const [fromApi, fromWorker, fromRuntime, fromGateway] = [
      linesOf(api.logs),
      linesOf(workerLogs),
      linesOf(runtimeLogs),
      linesOf(gatewayLogs),
    ];
    const about = { organizationId, sessionId };
    expect(fromApi).toContainEqual(expect.objectContaining({ ...about, msg: 'request completed' }));
    expect(fromWorker).toContainEqual(
      expect.objectContaining({ ...about, turnId: turn.id, kind: 'turn.dispatch', msg: 'job ended' }),
    );
    // Written deep inside the job, by code that knows nothing of the request.
    expect(fromWorker).toContainEqual(expect.objectContaining({ ...about, msg: 'runtime started' }));
    expect(fromApi).toContainEqual(
      expect.objectContaining({ ...about, turnId: turn.id, msg: 'turn sent to the machine' }),
    );
    expect(fromRuntime).toContainEqual(expect.objectContaining({ turnId: turn.id, msg: 'turn ended' }));
    const calls = fromGateway.filter(({ msg }) => msg === 'connector called');
    expect(calls).toHaveLength(2);
    for (const line of calls) expect(line).toMatchObject({ ...about, turnId: turn.id });
  });

  it('counts what happened in metrics that name no organization, person or session', async () => {
    const { api } = gateway;
    const texts: string[] = [];
    for (const url of [api.url, gateway.url]) {
      const response = await fetch(`${url}/metrics`);
      expect(response.status).toBe(200);
      texts.push(await response.text());
      // Passed on by a proxy on this host, so it may come from anywhere.
      const forwarded = await fetch(`${url}/metrics`, { headers: { 'x-forwarded-for': '10.0.0.1' } });
      expect(forwarded.status).toBe(401);
    }
    const source = { db: api.db.app, clock: systemClock, log: createLogger('silent'), health: worker.health };
    texts.push(await readMetrics(source));
    // The library puts the label for the service first or last, depending on the kind of metric.
    const text = texts.join('\n').replaceAll(/service="\w+",|,service="\w+"|\{service="\w+"\}/g, '');
    for (const series of [
      'yoke_turn_duration_seconds_count{harness="fake",outcome="completed"}',
      'yoke_http_request_duration_seconds_count{method="POST",route="/api/v1/orgs/:orgSlug/sessions",status="201"}',
      'yoke_runtime_connections',
      'yoke_gateway_call_duration_seconds_count{outcome="ok"}',
      'yoke_job_duration_seconds_count{kind="turn.dispatch",outcome="done"}',
      'yoke_event_delivery_attempts_total{outcome="delivered"}',
      'yoke_sessions{status="open"}',
      'yoke_machines{status="running",provider="local"}',
      'yoke_measurements_ok 1',
      'yoke_loop_ok{loop="reconciler"}',
    ]) {
      expect(text).toContain(series);
    }
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);
    expect(text).not.toMatch(/acme|example\.test/);

    // Then somebody looks because the database is gone, and still gets the rest.
    const broken = { ...source, db: new Proxy(source.db, { get: () => undefined }) };
    expect(await readMetrics(broken)).toContain('yoke_measurements_ok{service="worker"} 0');
  });

  it('refuses a request that is wrong without repeating the secret in it', async () => {
    const { api } = gateway;
    const ids = await api.db.owner.selectFrom('connectors').select('id').executeTakeFirstOrThrow();
    const secret = SECRETS['mistyped credential'];
    const wrong: [string, string, unknown][] = [
      ['PUT', `/connectors/${ids.id}/credential`, { credential: `${secret}\nsecond line` }],
      ['PUT', `/connectors/${ids.id}/credential`, { [secret.replaceAll('"', '')]: 1, credentials: secret }],
      ['POST', '/harness-accounts', { harness: 'fake', mode: secret, credential: secret }],
      [
        'POST',
        `/connectors/${ids.id}/harness-sign-ins/${randomUUID()}`,
        { returnAddress: `http://localhost:1/callback?code=${encodeURIComponent(secret)}` },
      ],
      [
        'POST',
        `/connectors/${ids.id}/harness-sign-ins/${randomUUID()}`,
        { returnAddress: `https://elsewhere.test/?code=${encodeURIComponent(secret)}` },
      ],
      [
        'POST',
        '/provider-profiles',
        { kind: 'daytona', name: 'x', credentials: { apiKey: secret, more: secret } },
      ],
      ['POST', '/secret-sources', { name: 'x', config: { kind: 'vault' }, credential: { token: secret } }],
      ['POST', '/webhooks', { name: 'x', secret }],
      ['POST', '/subscriptions', { name: 'x', secret }],
    ];
    for (const [method, path, body] of wrong) {
      const { status } = await admin.call(method, `${ORG}${path}`, body, { 'idempotency-key': randomUUID() });
      expect(status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
      expect(status, `${method} ${path}`).toBeLessThan(500);
      // Not JSON at all.
      const response = await fetch(`${api.url}${ORG}${path}`, {
        method,
        headers: { ...admin.credentials, 'content-type': 'application/json' },
        body: `{"credential": ${secret}`,
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
    }
    const guessed = await api.program(`yk_${secret}`).get('/api/v1/me');
    expect(guessed.status).toBe(401);
  });

  it('answers no GET with a secret, whoever asks', async () => {
    const { api } = gateway;
    const own = await ask<{ id: string }>(admin, 'POST', '/harness-account-pools', {
      name: 'Pool',
      harness: 'fake',
      accountIds: [],
    });
    expect(own.id).toBeTruthy();
    await ask(admin, 'POST', '/plugins', {
      ...{ from: 'upload', name: 'gate', scope: 'organization' },
      upload: { files: [{ path: 'commands/go.md', content: Buffer.from('Go.').toString('base64') }] },
    });
    await ask(admin, 'POST', '/invitations', { email: 'new@example.test' });
    await ask(admin, 'PUT', '/settings', {
      scope: 'organization',
      changes: [{ key: 'invitation.lifetimeDays', value: 3 }],
    });
    // An image in the session that the paths below name.
    const oldest = await api.db.owner
      .selectFrom('sessions')
      .select('id')
      .orderBy('id')
      .executeTakeFirstOrThrow();
    const upload = await admin.fetch('POST', `${ORG}/attachments`, pngImage(2, 2));
    const image = (await upload.json()) as Attachment;
    await ask(admin, 'POST', `/sessions/${oldest.id}/messages`, { body: 'Look', attachmentIds: [image.id] });
    // No turn asked for an approval or started a subagent, nobody signs in to a harness, and no GET names one.
    const ids = await resourceIds(api, api.acme.organizationId, api.acme.userId, {
      without: ['approvals', 'session_activities', 'harness_sign_ins'],
    });
    const { page_name: name } = await api.db.owner
      .selectFrom('access_grants')
      .select('page_name')
      .where('page_name', 'is not', null)
      .executeTakeFirstOrThrow();
    const known = { orgSlug: 'acme', host: 'github', name: name ?? '', version: '1', ...ids };
    const secrets = { ...SECRETS, ...issued };
    const callers = { owner: admin, member, token: api.program(issued['api token'] ?? '') };
    let read = 0;
    for (const { method, url } of api.routes) {
      // The sign-in routes lead to the identity provider.
      if (method !== 'GET' || url.endsWith('/events') || url.startsWith('/auth/')) continue;
      if (url.startsWith('/oauth/')) continue;
      for (const [who, browser] of Object.entries(callers)) {
        const query = QUERIES.find(([end]) => url.endsWith(end))?.[1] ?? '';
        // Only one of the sessions has a repository, and only one of the sources a login to AWS.
        const ids = {
          ...known,
          ...(url.includes('/repository') && { sessionId: repositorySession }),
          ...(url.includes('/aws-accounts') && { sourceId: portalSource, accountId: '111122223333' }),
        };
        const response = await browser.fetch('GET', pathOf(url, ids) + query);
        const text = (await response.text()) + JSON.stringify([...response.headers]);
        if (who === 'owner' && url.startsWith('/api/v1/orgs/')) {
          const right = EXPECTED.find(([end]) => url.endsWith(end))?.[1] ?? [200];
          expect(right, url).toContain(response.status);
        }
        if (response.status === 200) read++;
        expect(findLeaks(text, secrets), `${who}: ${url}`).toEqual([]);
      }
    }
    expect(read).toBeGreaterThan(60);
    for (const sessionId of sessions) {
      const stream = await TestEventSource.open(admin, sessionId);
      const snapshot = await stream.waitFor('snapshot');
      stream.close();
      expect(findLeaks(JSON.stringify(snapshot), secrets)).toEqual([]);
    }
  });

  it('leaves none in any table, log or delivery', async () => {
    const { api } = gateway;
    await until(
      async () =>
        !(await api.db.owner
          .selectFrom('event_deliveries')
          .select('id')
          .where('status', '=', 'pending')
          .executeTakeFirst()),
      'every event to be delivered',
      20_000,
    );
    await collectRuntimeLogs();
    const program = api.program(issued['api token'] ?? '');
    for (const sessionId of sessions) {
      const owner = sessionId === sessions.at(-1) ? program : admin;
      await ask(owner, 'POST', `/sessions/${sessionId}/end`);
    }
    await until(
      async () =>
        !(await api.db.owner
          .selectFrom('session_vms')
          .select('id')
          .where('status', '<>', 'destroyed')
          .executeTakeFirst()),
      'every machine to be gone',
      30_000,
    );

    const secrets = { ...SECRETS, ...issued };
    const tables = await dumpDatabase(api.db.owner);
    for (const table of ['events', 'audit_log', 'jobs', 'idempotency_keys', 'messages', 'secrets']) {
      expect(tables[table]?.length, table).toBeGreaterThan(0);
    }
    for (const table of ['webhook_deliveries', 'event_deliveries', 'gateway_tokens', 'runtime_tokens']) {
      expect(tables[table]?.length, table).toBeGreaterThan(0);
    }
    for (const [table, rows] of Object.entries(tables)) {
      expect(findLeaks(rows.join('\n'), secrets), table).toEqual([]);
    }
    const logs = {
      ...{ api: api.logs, gateway: gateway.logs, worker: workerLogs, runtime: runtimeLogs },
      'sign-in': signInLogs,
    };
    for (const [service, lines] of Object.entries(logs)) {
      const text = lines.join('\n');
      expect(text.length, service).toBeGreaterThan(200);
      expect(findLeaks(text, secrets), service).toEqual([]);
      // The address of a session's gateway holds its token.
      expect(text.match(/token=[\w-]{20,}/g), service).toBeNull();
    }
    expect(received).toContain('turn.completed');
    expect(findLeaks(received, secrets)).toEqual([]);
    // The search does find what is there: a message, which is no secret.
    const messages = tables['messages']?.join('\n') ?? '';
    expect(findLeaks(messages, { message: 'yoke/team__whoami_marker ran' })).toEqual([
      'message (plain)',
      'message (JSON string)',
      'message (JSON in a JSON string)',
    ]);
  });

  it('moves everything to a new key-encryption key, after which the old one is not needed', async () => {
    const { api } = gateway;
    const ids = (await api.db.owner.selectFrom('secrets').select(['id', 'revoked_at']).execute()).filter(
      ({ revoked_at }) => revoked_at === null,
    );
    expect(ids.length).toBeGreaterThan(6);
    const open = async (keyring: ReturnType<typeof testKeyring>) => {
      const store = createSecretStore({ keyring, clock: systemClock });
      const values: string[] = [];
      for (const { id } of ids) {
        values.push(
          await withTenant(api.db.app, api.acme, (trx) =>
            store.resolve(trx, api.acme, id, { purpose: 'gate', context: {} }),
          ),
        );
      }
      return values;
    };
    const before = await open(testKeyring(kek.old));
    await expect(open(testKeyring(kek.new))).rejects.toThrow('cannot be read');

    const both = createSecretStore({ keyring: testKeyring(kek.new, kek.old), clock: systemClock });
    expect(await rewrapAll(api.db.app, both)).toEqual({ rewrapped: ids.length, unreadable: 0 });
    expect(await open(testKeyring(kek.new))).toEqual(before);
    await expect(open(testKeyring(kek.old))).rejects.toThrow('cannot be read');
    expect(before).toContain(SECRETS['rotated harness credential']);
    expect(before).toContain(SECRETS['connector credential']);
  });
});
