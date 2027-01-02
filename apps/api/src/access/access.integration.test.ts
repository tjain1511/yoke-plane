import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import {
  createServer as createHttpServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  request as httpRequest,
  type RequestListener,
} from 'node:http';
import { type AddressInfo, connect, createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  AccessClientFrame,
  AccessEndReason,
  AccessGrant,
  AccessOpened,
  AccessServerFrame,
  AccessState,
  ErrorEnvelope,
} from '@yoke/contracts';
import type { Machine } from '@yoke/db';
import { SlowNetwork } from '@yoke/testing/slow-network';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { startTestApi, type TestApi, TestBrowser, until } from '../testing/api.ts';
import { LocalMachines } from '../testing/machines.ts';
import { bootMachine, currentMachine, moveMachine, RawRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const ORIGIN = 'http://127.0.0.1:5173';
const PAGES = 'http://ports.localhost:8080';
/** Notifications have to do it: the periodic check comes only every three seconds. */
const CUT_LIMIT_MS = 1_500;

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let machines: LocalMachines;
let echo: Server;
let echoPort: number;
const viewers: Viewer[] = [];

beforeAll(async () => {
  machines = await LocalMachines.create();
  api = await startTestApi({
    env: { YOKE_PLATFORM_ADMINS: 'admin@example.test', YOKE_PORTS_URL: PAGES },
  });
  [admin, member] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
  ]);
  echo = createServer((socket) => socket.on('error', () => undefined).pipe(socket));
  echo.listen(0, '127.0.0.1');
  await once(echo, 'listening');
  echoPort = (echo.address() as AddressInfo).port;
});
afterAll(async () => {
  await api.close();
  echo.close();
  await machines.close();
});
beforeEach(async () => {
  await api.db.owner.deleteFrom('settings_values').execute();
});
afterEach(async () => {
  for (const viewer of viewers.splice(0)) viewer.socket.terminate();
  await machines.destroyAll();
});

const runningSession = (owner = member, via = api) => machines.start(api, owner, via);

const accessPath = (sessionId: string) => `${ORG}/sessions/${sessionId}/access`;
const request = <T = AccessOpened>(
  browser: TestBrowser,
  sessionId: string,
  body: object = { kind: 'terminal' },
) => browser.call<T>('POST', accessPath(sessionId), body);

/** What the web app does with a ticket. */
class Viewer {
  readonly socket: WebSocket;
  readonly frames: AccessServerFrame[] = [];
  text = '';
  lastByteAt = 0;
  closed = false;
  status: number | undefined;
  /** Bytes of output, for the way back after a break. */
  received = 0;

  constructor(url: string, headers: Record<string, string>) {
    this.socket = new WebSocket(url.replace(/^http/, 'ws'), { headers });
    this.socket.on('message', (data: Buffer, isBinary) => {
      if (isBinary) {
        this.text += data.toString();
        this.received += data.length;
        this.lastByteAt = performance.now();
      } else {
        this.frames.push(JSON.parse(data.toString()) as AccessServerFrame);
      }
    });
    this.socket.on('unexpected-response', (upgrade, response) => {
      this.status = response.statusCode;
      upgrade.destroy();
    });
    this.socket.on('error', () => undefined);
    this.socket.on('close', () => {
      this.closed = true;
    });
    viewers.push(this);
  }

  type(text: string): void {
    this.socket.send(Buffer.from(text), { binary: true });
  }
  tell(frame: AccessClientFrame): void {
    this.socket.send(JSON.stringify(frame));
  }
  get reason(): AccessEndReason | undefined {
    return this.frames.flatMap((frame) => (frame.type === 'ended' ? [frame.reason] : []))[0];
  }
  get resumeKey(): string {
    return this.frames.flatMap((frame) => (frame.type === 'ready' ? [frame.flow?.resumeKey] : []))[0] ?? '';
  }
  ready = () => until(() => this.frames.some(({ type }) => type === 'ready'), 'both ends to be joined');
  ended = () => until(() => this.closed && this.reason, 'the end');
  refused = () => until(() => this.status, 'a refusal');
}

const view = (
  browser: TestBrowser,
  { streamPath, ticket }: Pick<AccessOpened, 'streamPath' | 'ticket'>,
  { url = api.url, headers = {} }: { url?: string; headers?: Record<string, string> } = {},
) =>
  new Viewer(`${url}${streamPath}?ticket=${ticket}`, { ...browser.credentials, origin: ORIGIN, ...headers });

async function open(
  browser: TestBrowser,
  sessionId: string,
  body?: object,
  url?: string,
): Promise<{ viewer: Viewer; grant: AccessGrant }> {
  const answer = await request(browser, sessionId, body);
  if (answer.status !== 201) throw new Error(JSON.stringify(answer.body));
  const viewer = view(browser, answer.body, url === undefined ? {} : { url });
  await viewer.ready();
  return { viewer, grant: answer.body.grant };
}

/** Processes, zombies aside, of the session that a shell leads. */
const alive = (shell: number): string[] =>
  readdirSync('/proc').filter((name) => {
    if (!/^\d+$/.test(name)) return false;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const [state, , , session] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return Number(session) === shell && state !== 'Z';
    } catch {
      return false;
    }
  });

/** Starts something that writes all the time, and returns the ID of the shell. */
async function chatter(viewer: Viewer): Promise<number> {
  viewer.type('echo "shell=$$."; while :; do echo tick; sleep 0.02; done\r');
  await until(() => /shell=\d+\.[^]*tick\r\n[^]*tick\r\n/.test(viewer.text), 'output');
  return Number(/shell=(\d+)\./.exec(viewer.text)?.[1]);
}

const setOrganization = async (...changes: { key: string; value?: unknown; locked?: boolean }[]) => {
  const answer = await admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes });
  if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
};
const grantRow = (id: string) =>
  api.db.owner.selectFrom('access_grants').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const auditOf = async (grantId: string) =>
  (await api.audit()).filter(({ detail }) => (detail as { grantId?: string }).grantId === grantId);
const ending = (grantId: string) =>
  until(
    async () => (await auditOf(grantId)).find(({ action }) => action === 'access.ended')?.detail,
    'the end in the audit log',
  );

describe('a terminal through the platform', () => {
  it('runs commands on the machine, and leaves a trace without content', async () => {
    const { sessionId, machine } = await runningSession();
    const state = await member.get<AccessState>(accessPath(sessionId));
    expect(state.body).toEqual({
      terminal: { available: true, refusal: null },
      port: { available: true, refusal: null },
      page: { available: true, refusal: null },
      ssh: { available: false, refusal: 'not_configured', names: true, hasKey: false, directory: null },
      // The machine of this test has no such programs.
      desktop: { available: false, refusal: 'not_supported', mayDrive: false, watchFirst: false },
      allowedPorts: ['1-65535'],
      publicPages: false,
      listening: [],
      sshServer: null,
      grants: [],
    });

    const { viewer, grant } = await open(member, sessionId);
    expect(grant).toMatchObject({ kind: 'terminal', port: null, generation: 1, endedAt: null });
    expect(viewer.frames).toEqual([{ type: 'ready', expiresAt: grant.expiresAt }]);
    viewer.tell({ type: 'resize', cols: 132, rows: 40 });
    await until(() => {
      viewer.type('stty size; echo "sec""ret-$((6 * 7))"\r');
      return viewer.text.includes('40 132\r') && viewer.text.includes('secret-42');
    }, 'the output of a command');

    // Nothing of what the runtime was started with, and nothing of the platform.
    viewer.type('env; echo "do""ne"\r');
    await until(() => viewer.text.includes('done'), 'the environment');
    expect(viewer.text).not.toMatch(/YOKE_(?!ENVIRONMENT_REVISION)|TOKEN/);

    // Written down before anything passes.
    const listed = await member.get<AccessState>(accessPath(sessionId));
    expect(listed.body.grants).toMatchObject([{ id: grant.id, user: { email: 'member@example.test' } }]);
    expect(listed.body.grants[0]?.connectedAt).not.toBeNull();

    viewer.type('exit\r');
    expect(await viewer.ended()).toBe('closed');
    const detail = await ending(grant.id);
    expect(detail).toMatchObject({ reason: 'closed', connected: true, kind: 'terminal', generation: 1 });
    const { bytes_from_machine: received, bytes_to_machine: sent } = await grantRow(grant.id);
    expect(received).toBe(Buffer.byteLength(viewer.text));
    expect(sent).toBeGreaterThan(20);
    expect(detail).toMatchObject({ bytesFromMachine: received, bytesToMachine: sent });
    expect((await auditOf(grant.id)).map(({ action }) => action)).toEqual([
      'access.opened',
      'access.connected',
      'access.ended',
    ]);

    const events = await api.db.owner.selectFrom('events').selectAll().execute();
    const grants = await api.db.owner.selectFrom('access_grants').selectAll().execute();
    const machineLog = readFileSync(
      join(
        machines.baseDir,
        readdirSync(machines.baseDir).find((name) => name.includes(encodeURIComponent(machine.machineKey))) ??
          '',
        'runtime.log',
      ),
      'utf8',
    );
    expect(machineLog).toContain('access opened');
    const traces = [JSON.stringify([events, grants, await api.audit()]), api.logs.join(''), machineLog].join(
      '\n',
    );
    expect(traces).not.toMatch(/secret-42|stty|COLORTERM/);
    expect(traces).not.toMatch(/ticket=/);
  });

  it('is refused, and says why', async () => {
    const { sessionId, machine } = await runningSession();
    const viewer = await api.browser('viewer@example.test');
    const other = await api.browser('member2@example.test');
    const refusal = async (browser: TestBrowser, body?: object) => {
      const { status, body: answer } = await request<ErrorEnvelope>(browser, sessionId, body);
      return [status, answer.error.code];
    };
    // Sessions of others look as if they did not exist. Admins see them, and still may not enter.
    expect(await refusal(viewer)).toEqual([404, 'not_found']);
    expect(await refusal(other)).toEqual([404, 'not_found']);
    expect(await refusal(admin)).toEqual([403, 'forbidden']);
    expect((await admin.get<AccessState>(accessPath(sessionId))).body.terminal.refusal).toBe('not_owner');
    const elsewhere = `/api/v1/orgs/globex/sessions/${sessionId}/access`;
    expect((await member.call('POST', elsewhere, { kind: 'terminal' })).status).toBe(404);
    const foreigner = (await admin.call('POST', elsewhere, { kind: 'terminal' })).status;
    expect(foreigner).toBe(404);

    const { body: token } = await member.post<{ token: string }>('/api/v1/me/tokens', {
      organizationId: api.acme.organizationId,
      name: 'a program',
      scopes: ['session.read_own', 'session.message', 'session.end'],
    });
    expect(await refusal(api.program(token.token))).toEqual([403, 'forbidden']);

    expect(await refusal(member, { kind: 'port' })).toEqual([400, 'validation_failed']);
    await setOrganization({ key: 'access.terminalEnabled', value: false });
    expect(await refusal(member)).toEqual([422, 'not_allowed_by_policy']);
    await setOrganization(
      { key: 'access.terminalEnabled', value: true },
      { key: 'access.allowedPorts', value: ['3000', '8000-8999'] },
    );
    expect(await refusal(member, { kind: 'port', port: 5432 })).toEqual([422, 'not_allowed_by_policy']);
    await setOrganization({ key: 'access.portForwardingEnabled', value: false });
    expect(await refusal(member, { kind: 'port', port: 3000 })).toEqual([422, 'not_allowed_by_policy']);

    await moveMachine(api, machine, ['idle_deadline']);
    expect(await refusal(member)).toEqual([409, 'machine_not_running']);
    await member.post(`${ORG}/sessions/${sessionId}/end`);
    expect(await refusal(member)).toEqual([409, 'session_closed']);
    expect(
      (await api.audit()).some(
        ({ action, outcome }) => action === 'permission.denied' && outcome === 'denied',
      ),
    ).toBe(true);
  });

  it('is refused by a machine whose runtime does not know it', async () => {
    const { id } = await api.createSession(member);
    const { token } = await bootMachine(api, id);
    const raw = await RawRuntime.connect(api, token);
    await raw.next('welcome');
    const { status, body } = await request<ErrorEnvelope>(member, id);
    expect([status, body.error.code]).toEqual([422, 'not_supported_by_machine']);
    raw.drop();
  });

  it('is open to admins only when a setting says so', async () => {
    const { sessionId } = await runningSession();
    await setOrganization({ key: 'access.adminsMayOpen', value: true });
    const { viewer, grant } = await open(admin, sessionId);
    const shell = await chatter(viewer);
    expect((await auditOf(grant.id))[0]?.detail).toMatchObject({ ownSession: false });
    await setOrganization({ key: 'access.adminsMayOpen', value: false });
    expect(await viewer.ended()).toBe('disabled');
    await until(() => alive(shell).length === 0, 'the shell to be gone');
  });

  it('accepts a ticket once, in time, from the browser and page it was made for', async () => {
    const { sessionId } = await runningSession();
    const { body } = await request(member, sessionId);
    const stranger = await api.browser('member@example.test');
    const attempts: [TestBrowser, Parameters<typeof view>[2], Partial<AccessOpened>, number][] = [
      [member, { headers: { origin: 'https://evil.test' } }, {}, 403],
      [member, { headers: { origin: '' } }, {}, 403],
      [member, { headers: { cookie: '' } }, {}, 401],
      // The same person, signed in somewhere else.
      [stranger, {}, {}, 403],
      [admin, {}, {}, 403],
      [member, {}, { ticket: 'x'.repeat(43) }, 403],
      [member, {}, { ticket: '' }, 403],
      [member, {}, { streamPath: body.streamPath.replace('/acme/', '/globex/') }, 404],
      [member, {}, { streamPath: body.streamPath.replace('/stream', '/other') }, 404],
    ];
    for (const [browser, options, change, status] of attempts) {
      expect(
        await view(browser, { ...body, ...change }, options).refused(),
        JSON.stringify([options, change]),
      ).toBe(status);
    }
    // None of that used it up.
    const viewer = view(member, body);
    await viewer.ready();
    expect(await view(member, body).refused()).toBe(403);
    viewer.tell({ type: 'close' });
    expect(await viewer.ended()).toBe('closed');
    expect(await view(member, body).refused()).toBe(403);

    const late = (await request(member, sessionId)).body;
    api.clock.advance(31);
    expect(await view(member, late).refused()).toBe(403);
  });

  it('gives the machine a token that works once, for the socket somebody waits for', async () => {
    const { id } = await api.createSession(member);
    const { token } = await bootMachine(api, id);
    const raw = await RawRuntime.open(api);
    raw.send({
      type: 'hello',
      protocol: 1,
      token,
      runtimeVersion: 'raw',
      harnesses: ['fake'],
      access: ['terminal'],
    });
    await raw.next('welcome');
    const { body } = await request(member, id);
    expect(raw.all('access.open')).toEqual([]);
    const dial = (grantId: string, bearer?: string) =>
      new Viewer(
        `${api.url}/runtime/v1/access/${grantId}`,
        bearer === undefined ? {} : { authorization: `Bearer ${bearer}` },
      );
    // Nobody is there yet.
    expect(await dial(body.grant.id, 'x'.repeat(43)).refused()).toBe(404);

    const viewer = view(member, body);
    const asked = await raw.next('access.open');
    expect(asked).toMatchObject({ grantId: body.grant.id, kind: 'terminal', port: null, url: null });
    expect(asked.maxSeconds).toBeLessThanOrEqual(28_800);
    expect(await dial(body.grant.id).refused()).toBe(401);
    expect(await dial(body.grant.id, 'x'.repeat(43)).refused()).toBe(401);
    expect(await dial(body.grant.id, body.ticket).refused()).toBe(401);
    const machine = dial(body.grant.id, asked.token);
    await once(machine.socket, 'open');
    expect(await dial(body.grant.id, asked.token).refused()).toBe(404);
    machine.socket.send('{"type":"failed"}');
    expect(await viewer.ended()).toBe('refused_by_machine');
    expect(await dial(body.grant.id, asked.token).refused()).toBe(404);
    // Only hashes are kept.
    expect(JSON.stringify(await grantRow(body.grant.id))).not.toContain(asked.token);
    expect(api.logs.join('')).not.toContain(asked.token);

    // A machine can only report about its own grants.
    const other = await runningSession();
    const theirs = await open(member, other.sessionId);
    raw.send({ type: 'access.failed', grantId: theirs.grant.id });
    await sleep(200);
    expect(theirs.viewer.closed).toBe(false);
    raw.drop();
  });

  it.each(['the first token', 'the second token'])(
    'is asked for again when the machine connects anew, and opens with %s',
    async (which) => {
      const { id: sessionId } = await api.createSession(member);
      const { token } = await bootMachine(api, sessionId);
      const before = await RawRuntime.connect(api, token, { access: ['terminal'] });
      const { resumeToken } = await before.next('welcome');
      const { body } = await request(member, sessionId);
      const viewer = view(member, body);
      // As right after a pause: the question goes into a connection that no longer leads anywhere.
      const lost = await before.next('access.open');
      const after = await RawRuntime.connect(api, resumeToken, { access: ['terminal'] });
      const again = await after.next('access.open');
      expect(again).toMatchObject({ grantId: body.grant.id, kind: 'terminal' });
      expect(again.token).not.toBe(lost.token);

      const [used, other] = which === 'the first token' ? [lost, again] : [again, lost];
      const dial = (bearer: string) =>
        new Viewer(`${api.url}/runtime/v1/access/${body.grant.id}`, { authorization: `Bearer ${bearer}` });
      const machine = dial(used.token);
      await once(machine.socket, 'open');
      // One of them, once.
      expect(await dial(other.token).refused()).toBe(404);
      machine.socket.send('{"type":"opened"}');
      await viewer.ready();
      after.drop();
    },
  );

  it('is limited in number', async () => {
    const { sessionId } = await runningSession();
    const statuses = await Promise.all(
      Array.from({ length: 22 }, async () => (await request(member, sessionId)).status),
    );
    expect(statuses.filter((status) => status === 201)).toHaveLength(20);
    expect(statuses.filter((status) => status === 409)).toHaveLength(2);
  });

  it('forgets tickets that nobody used', async () => {
    const { sessionId } = await runningSession();
    const quick = await startTestApi({ replicaOf: api, timings: { accessSweepMs: 50 } });
    const { body } = await request(member, sessionId);
    api.clock.advance(45);
    expect(await ending(body.grant.id)).toMatchObject({ reason: 'unused', connected: false });
    await quick.close();
  });
});

describe('a connection that breaks', () => {
  /** What the web app of today asks for. */
  const watchFlow = (url: string, { streamPath, ticket }: AccessOpened) =>
    new Viewer(`${url}${streamPath}?ticket=${ticket}&flow=1`, { ...member.credentials, origin: ORIGIN });

  it('goes on where it was, for the same browser only', async () => {
    const { sessionId } = await runningSession();
    const { body } = await request(member, sessionId);
    const network = await SlowNetwork.start({ port: Number(new URL(api.url).port), oneWayMs: 5 });
    const first = watchFlow(network.url, body);
    await first.ready();
    // One job with a trap. A loop of the shell itself starts one program after the other, and goes on when
    // an interrupt meets one that is just over: about 2 of 100 were lost so, also without the platform.
    first.type('(trap "exit 130" INT; n=0; while sleep 0.01; do n=$((n+1)); echo "tick-$n."; done)\r');
    await until(() => first.text.includes('tick-5.'), 'output');
    network.cut();
    await until(() => first.closed, 'the break');

    const back = (
      browser: TestBrowser,
      change: Record<string, string> = {},
      query = `resume=${first.resumeKey}&from=${String(first.received)}`,
    ) =>
      new Viewer(`${api.url}${body.streamPath}?${query}`, {
        ...browser.credentials,
        origin: ORIGIN,
        ...change,
      });
    const stranger = await api.browser('member@example.test');
    expect(await back(stranger).refused()).toBe(403);
    expect(await back(member, { origin: 'https://evil.test' }).refused()).toBe(403);
    expect(await back(member, { cookie: '' }).refused()).toBe(401);
    expect(await back(member, {}, `resume=${'x'.repeat(43)}&from=0`).refused()).toBe(403);
    const second = back(member);
    await second.ready();
    await until(() => second.text.includes('tick-60.'), 'the rest', 15_000);
    // One shell, and every line of it once.
    const lines = [...(first.text + second.text).matchAll(/tick-(\d+)\./g)].map(([, count]) => Number(count));
    expect(lines).toEqual(lines.map((_, index) => index + 1));

    second.type('\x03');
    // What is typed at the same time as an interrupt goes with it.
    await until(() => /\^C[^]*\$ /.test(second.text), 'the prompt');
    second.type('exit\r');
    expect(await second.ended()).toBe('closed');
    // Whoever saw it end finds that in the audit log.
    expect((await auditOf(body.grant.id)).at(-1)?.detail).toMatchObject({ reason: 'closed' });
    const { bytes_from_machine: bytes } = await grantRow(body.grant.id);
    expect(bytes).toBe(first.received + second.received);
    expect((await auditOf(body.grant.id)).map(({ action }) => action)).toEqual([
      'access.opened',
      'access.connected',
      'access.ended',
    ]);
    expect(api.logs.join('')).not.toContain(first.resumeKey);
    expect(await back(member).refused()).toBe(403);
    await network.close();
  });

  it('shows a page that was loaded again what was there, and tells the one before', async () => {
    const { sessionId } = await runningSession();
    const { body } = await request(member, sessionId);
    const first = watchFlow(api.url, body);
    await first.ready();
    first.type('echo "be""fore"\r');
    await until(() => first.text.includes('before'), 'output');
    const again = () =>
      new Viewer(`${api.url}${body.streamPath}?resume=${first.resumeKey}&replay=1`, {
        ...member.credentials,
        origin: ORIGIN,
      });
    const replaced = once(first.socket, 'close') as Promise<[number]>;
    const second = again();
    await second.ready();
    await until(() => second.text.includes('before'), 'the output from before');
    expect(second.text).toBe(first.text);
    expect(second.frames[0]).toMatchObject({ type: 'ready', flow: { from: 0 } });
    const [code] = await replaced;
    expect(code).toBe(4001);
    second.type('echo "af""ter"\r');
    await until(() => second.text.includes('after'), 'the same shell');
    // The key of the first connection is used up.
    expect(await again().refused()).toBe(403);
  });

  it('ends the shell when nobody comes back', async () => {
    const quick = await startTestApi({ replicaOf: api, timings: { accessResumeMs: 300 } });
    const { sessionId } = await runningSession(member, quick);
    const { body } = await request(member, sessionId);
    const viewer = watchFlow(quick.url, body);
    await viewer.ready();
    const shell = await chatter(viewer);
    const leftAt = performance.now();
    viewer.socket.terminate();
    await until(() => alive(shell).length === 0, 'the shell to be gone');
    // Not before they had the time to come back.
    expect(performance.now() - leftAt).toBeGreaterThan(290);
    expect(await ending(body.grant.id)).toMatchObject({ reason: 'closed' });
    await quick.close();
  });
});

describe('a port through the platform', () => {
  it('carries bytes to a server on the machine and back', async () => {
    const { sessionId } = await runningSession();
    const { viewer, grant } = await open(member, sessionId, { kind: 'port', port: echoPort });
    // More than fits into any buffer on the way.
    const block = 'x'.repeat(256 * 1024);
    for (let i = 0; i < 40; i++) viewer.type(block);
    await until(() => viewer.text.length === 40 * block.length, 'everything to come back');
    viewer.tell({ type: 'close' });
    expect(await viewer.ended()).toBe('closed');
    expect(await ending(grant.id)).toMatchObject({ port: echoPort, bytesToMachine: 40 * block.length });
  });

  it('ends when nothing listens, and when the port is no longer allowed', async () => {
    const { sessionId } = await runningSession();
    const { body } = await request(member, sessionId, { kind: 'port', port: 1 });
    expect(await view(member, body).ended()).toBe('refused_by_machine');
    const { viewer } = await open(member, sessionId, { kind: 'port', port: echoPort });
    await setOrganization({ key: 'access.allowedPorts', value: ['1'] });
    expect(await viewer.ended()).toBe('disabled');
  });
});

describe('the cut', () => {
  const triggers: [string, AccessEndReason, (at: Held) => Promise<unknown>][] = [
    ['the user ends it', 'ended_by_user', ({ path }) => member.call('DELETE', path)],
    ['an admin ends it', 'ended_by_admin', ({ path }) => admin.call('DELETE', path)],
    ['the session ends', 'session_ended', ({ sessionId }) => member.post(`${ORG}/sessions/${sessionId}/end`)],
    ['the machine pauses', 'machine_paused', ({ machine }) => moveMachine(api, machine, ['idle_deadline'])],
    ['the machine is destroyed', 'machine_stopped', ({ machine }) => moveMachine(api, machine, ['end'])],
    [
      'the terminal is turned off',
      'disabled',
      () => setOrganization({ key: 'access.terminalEnabled', value: false }),
    ],
    [
      'the platform locks it off',
      'disabled',
      async () => {
        const changes = [{ key: 'access.terminalEnabled', value: false, locked: true }];
        const { status } = await admin.call('PUT', '/api/v1/platform/settings', { changes });
        expect(status).toBe(200);
      },
    ],
    ['the user signs out', 'signed_out', ({ browser }) => browser.post('/auth/logout')],
    [
      'the user becomes a viewer',
      'permission_lost',
      ({ userId }) => admin.call('PATCH', `${ORG}/members/${userId}`, { role: 'viewer' }),
    ],
    [
      'the user is removed',
      'permission_lost',
      ({ userId }) => admin.call('DELETE', `${ORG}/members/${userId}`),
    ],
  ];
  interface Held {
    browser: TestBrowser;
    sessionId: string;
    machine: Machine;
    userId: string;
    path: string;
  }
  const members = () =>
    api.db.owner
      .selectFrom('memberships')
      .innerJoin('users', 'users.id', 'user_id')
      .selectAll('memberships')
      .where('email', '=', 'member@example.test')
      .where('organization_id', '=', api.acme.organizationId)
      .executeTakeFirstOrThrow();

  it.each(triggers)('comes at once when %s', async (_name, reason, pull) => {
    const membership = await members();
    const browser = await api.browser('member@example.test');
    const { sessionId, machine } = await runningSession(browser);
    const { viewer, grant } = await open(browser, sessionId);
    const shell = await chatter(viewer);
    expect(alive(shell).length).toBeGreaterThan(0);

    const pulledAt = performance.now();
    await pull({
      browser,
      sessionId,
      machine,
      userId: membership.user_id,
      path: `${accessPath(sessionId)}/${grant.id}`,
    });
    // Removal ends the sessions as well; either reason is right then.
    const told = await viewer.ended();
    if (reason === 'permission_lost') expect(['permission_lost', 'session_ended']).toContain(told);
    else expect(told).toBe(reason);
    expect(viewer.lastByteAt - pulledAt).toBeLessThan(CUT_LIMIT_MS);
    const received = viewer.text.length;
    await until(() => alive(shell).length === 0, 'the shell to be gone');
    expect(performance.now() - pulledAt).toBeLessThan(CUT_LIMIT_MS);
    expect(viewer.text.length).toBe(received);
    expect(await ending(grant.id)).toMatchObject({ reason: told });

    await api.db.owner
      .insertInto('memberships')
      .values(membership)
      .onConflict((c) => c.columns(['organization_id', 'user_id']).doUpdateSet({ role: membership.role }))
      .execute();
  });

  it('comes when the time is over', async () => {
    await setOrganization({ key: 'access.maxGrantSeconds', value: 1 });
    const { sessionId } = await runningSession();
    const { viewer, grant } = await open(member, sessionId);
    const shell = await chatter(viewer);
    expect(await viewer.ended()).toBe('expired');
    expect(viewer.lastByteAt).toBeGreaterThan(0);
    await until(() => alive(shell).length === 0, 'the shell to be gone', 1_500);
    expect(await ending(grant.id)).toMatchObject({ reason: 'expired' });
  });

  it('comes from the periodic check when no notification arrived', async () => {
    const quick = await startTestApi({ replicaOf: api, timings: { accessCheckMs: 200 } });
    const { sessionId } = await runningSession(member, quick);
    const { viewer } = await open(member, sessionId, undefined, quick.url);
    const shell = await chatter(viewer);
    // Behind the back of the platform, which announces its own changes.
    await api.db.owner
      .updateTable('sessions')
      .set({ status: 'archived' })
      .where('id', '=', sessionId)
      .execute();
    const pulledAt = performance.now();
    expect(await viewer.ended()).toBe('session_ended');
    expect(performance.now() - pulledAt).toBeLessThan(1_000);
    await until(() => alive(shell).length === 0, 'the shell to be gone');
    await quick.close();
  });

  it('comes when the api stops, and when the browser goes away', async () => {
    const stopping = await startTestApi({ replicaOf: api });
    const { sessionId } = await runningSession(member, stopping);
    const first = await open(member, sessionId, undefined, stopping.url);
    const firstShell = await chatter(first.viewer);
    first.viewer.socket.terminate();
    await until(() => alive(firstShell).length === 0, 'the shell to be gone');
    expect(await ending(first.grant.id)).toMatchObject({ reason: 'closed' });

    const second = await open(member, sessionId, undefined, stopping.url);
    const secondShell = await chatter(second.viewer);
    await stopping.close();
    expect(await second.viewer.ended()).toBe('platform_unavailable');
    await until(() => alive(secondShell).length === 0, 'the shell to be gone');
    expect(await ending(second.grant.id)).toMatchObject({ reason: 'platform_unavailable' });
  });
});

describe('a page of a port', () => {
  interface Seen {
    method: string | undefined;
    url: string | undefined;
    headers: IncomingHttpHeaders;
    connection: number | undefined;
  }
  /** What an agent may have started on the machine: a server with links, cookies and redirects. */
  async function site(answer?: RequestListener) {
    const seen: Seen[] = [];
    const server = createHttpServer((asked, response) => {
      const { method, url, headers, socket } = asked;
      seen.push({ method, url, headers, connection: socket.remotePort });
      if (answer) answer(asked, response);
      else if (url === '/old') {
        response.writeHead(302, { location: `http://localhost:${String(port)}/new?x=1` }).end();
      } else if (url === '/cookies') {
        response.setHeader('set-cookie', ['a=1; Domain=ports.localhost; Path=/', 'yoke_page=mine']);
        response.setHeader('strict-transport-security', 'max-age=1');
        response.end();
      } else if (method === 'POST') asked.pipe(response);
      else response.end(`the page at ${String(url)}`);
    });
    const sockets = new WebSocketServer({ server });
    sockets.on('connection', (socket) => {
      socket.on('message', (data: Buffer) => {
        socket.send(`echo ${data.toString()}`);
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    sites.push(() => {
      for (const client of sockets.clients) client.terminate();
      server.closeAllConnections();
      server.close();
    });
    return { port, seen };
  }
  const sites: (() => void)[] = [];
  afterEach(() => {
    for (const stop of sites.splice(0)) stop();
  });

  const pagesPath = (sessionId: string) => `${ORG}/sessions/${sessionId}/pages`;
  const openPage = (browser: TestBrowser, sessionId: string, body: object) =>
    browser.call<AccessGrant & ErrorEnvelope>('POST', pagesPath(sessionId), body);

  interface Got {
    status: number | undefined;
    headers: IncomingHttpHeaders;
    text: string;
  }
  /** A browser finds the names below `localhost` on this machine; the test has to say so. */
  async function visit(
    address: string,
    {
      method = 'GET',
      body,
      headers = {},
      via = api.url,
    }: { method?: string; body?: string; headers?: Record<string, string>; via?: string } = {},
  ): Promise<Got> {
    const { host, pathname, search } = new URL(address);
    const asked = httpRequest(`${via}${pathname}${search}`, {
      method,
      headers: { host, ...headers },
      agent: false,
    });
    asked.end(body);
    const [response] = (await once(asked, 'response')) as [IncomingMessage];
    let text = '';
    for await (const chunk of response) text += String(chunk);
    return { status: response.statusCode, headers: response.headers, text };
  }
  const AS_PAGE = { 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none' };
  /** Follows the address of a page, through the product, which knows who somebody is. */
  async function enter(browser: TestBrowser, address: string, path = '/') {
    const { origin } = new URL(address);
    const sent = await visit(`${origin}${path}`, { headers: AS_PAGE });
    const entry = new URL(sent.headers.location ?? '');
    const link = await browser.fetch('GET', `${entry.pathname}${entry.search}`);
    const ticket = link.headers.get('location') ?? '';
    if (!ticket.startsWith(origin)) return { link, ticket, answer: undefined, cookie: '', origin };
    const answer = await visit(ticket);
    const cookie = answer.headers['set-cookie']?.[0]?.split(';')[0] ?? '';
    return { link, ticket, answer, cookie, origin };
  }
  async function shown(browser = member) {
    const { sessionId, machine } = await runningSession(browser);
    const { port, seen } = await site();
    const { status, body: grant } = await openPage(browser, sessionId, { port, label: 'Preview' });
    expect(status).toBe(201);
    return { sessionId, machine, port, seen, grant, ...(await enter(browser, grant.address ?? '')) };
  }

  it('is shown at an address of its own, after a ticket that works once', async () => {
    const { sessionId, seen, port, grant, link, ticket, answer, cookie, origin } = await shown();
    expect(grant).toMatchObject({ kind: 'page', port, label: 'Preview', endedAt: null, public: false });
    expect(link.status).toBe(303);
    expect(grant.address).toBe(`${origin}/`);
    expect(new URL(origin).host).toMatch(
      new RegExp(`^${String(port)}-[a-z2-7]{16}\\.ports\\.localhost:8080$`),
    );
    expect(answer).toMatchObject({ status: 303, headers: { location: '/', 'cache-control': 'no-store' } });
    expect(answer?.headers['set-cookie']?.[0]).toMatch(/; HttpOnly; SameSite=Lax$/);

    expect(await visit(`${origin}/a?b=c`, { headers: { cookie: `${cookie}; own=1` } })).toMatchObject({
      status: 200,
      text: 'the page at /a?b=c',
    });
    // The server is asked as from the machine itself, and never sees the cookie of the platform.
    expect(seen[0]?.headers).toMatchObject({ host: `localhost:${String(port)}`, cookie: 'own=1' });

    expect((await visit(ticket)).status).toBe(403);
    expect((await visit(`${origin}/`)).status).toBe(401);
    expect((await visit(`${origin}/`, { headers: { cookie: `${cookie}x` } })).status).toBe(401);
    const state = await member.get<AccessState>(accessPath(sessionId));
    // The page, and none of its connections.
    expect(state.body.grants).toMatchObject([{ id: grant.id, user: { email: 'member@example.test' } }]);
    expect(state.body.grants).toHaveLength(1);
    expect(state.body.grants[0]?.connectedAt).not.toBeNull();
  });

  it('works like the server on the machine: bodies, redirects, cookies and WebSockets', async () => {
    const { seen, port, cookie, origin, sessionId, grant } = await shown();
    const headers = { cookie };
    const large = 'x'.repeat(3 * 1024 * 1024);
    const posted = await visit(`${origin}/form`, {
      method: 'POST',
      body: large,
      headers: { ...headers, origin, 'sec-fetch-site': 'same-origin' },
    });
    expect(posted.text.length).toBe(large.length);
    expect(seen.at(-1)?.headers.origin).toBe(`http://localhost:${String(port)}`);

    const moved = await visit(`${origin}/old`, { headers });
    expect(moved).toMatchObject({ status: 302, headers: { location: `${origin}/new?x=1` } });
    const answer = await visit(`${origin}/cookies`, { headers });
    expect(answer.headers['set-cookie']).toEqual(['a=1; Path=/']);
    expect(answer.headers['strict-transport-security']).toBeUndefined();
    // Connections are used again.
    expect(new Set(seen.map(({ connection }) => connection)).size).toBeLessThan(seen.length);

    const { host } = new URL(origin);
    const connect = (from: string) =>
      new WebSocket(`${api.url.replace('http', 'ws')}/live`, { headers: { host, cookie, origin: from } });
    const socket = connect(origin);
    await once(socket, 'open');
    socket.send('hello');
    expect(String(((await once(socket, 'message')) as [Buffer])[0])).toBe('echo hello');
    const foreign = connect('http://evil.test');
    foreign.on('error', () => undefined);
    const [, refused] = (await once(foreign, 'unexpected-response')) as [unknown, IncomingMessage];
    expect(refused.statusCode).toBe(403);

    await member.call('DELETE', `${accessPath(sessionId)}/${grant.id}`);
    await once(socket, 'close');
  });

  it('is kept from other sites and from other pages, which a browser sends the cookie for', async () => {
    const { cookie, origin, seen } = await shown();
    const from = async (site: string, mode: string, method = 'GET') =>
      (
        await visit(`${origin}/`, {
          method,
          headers: { cookie, 'sec-fetch-site': site, 'sec-fetch-mode': mode },
        })
      ).status;
    expect(await from('same-site', 'cors')).toBe(403);
    expect(await from('same-site', 'no-cors')).toBe(403);
    expect(await from('cross-site', 'navigate', 'POST')).toBe(403);
    expect(seen).toEqual([]);
    expect(await from('cross-site', 'navigate')).toBe(200);
    // Names that are no page never reach the api behind, and hosts that are none of ours do.
    expect((await visit('http://nothing.ports.localhost:8080/healthz')).status).toBe(401);
    expect((await visit('http://127.0.0.1:8080/healthz')).status).toBe(200);
  });

  it('says so when nothing listens, and works once something does', async () => {
    const { sessionId } = await runningSession();
    const { port } = await site();
    for (const stop of sites.splice(0)) stop();
    const { body: grant } = await openPage(member, sessionId, { port });
    const { cookie, origin } = await enter(member, grant.address ?? '');
    const failed = await visit(`${origin}/`, { headers: { cookie } });
    expect(failed.status).toBe(502);
    expect(failed.text).toContain(`Nothing answers on port ${String(port)}`);
    const server = createHttpServer((_asked, response) => response.end('now')).listen(port, '127.0.0.1');
    sites.push(() => server.close());
    await once(server, 'listening');
    expect((await visit(`${origin}/`, { headers: { cookie } })).text).toBe('now');
  });

  it('is refused, and says why', async () => {
    const { sessionId, machine } = await runningSession();
    const refusal = async (browser: TestBrowser, body: object = { port: 3000 }) => {
      const { status, body: answer } = await openPage(browser, sessionId, body);
      return status < 400 ? status : [status, answer.error.code];
    };
    expect(await refusal(await api.browser('viewer@example.test'))).toEqual([404, 'not_found']);
    expect(await refusal(await api.browser('member2@example.test'))).toEqual([404, 'not_found']);
    expect(await refusal(admin)).toEqual([403, 'forbidden']);
    expect(await refusal(member, { port: 0 })).toEqual([400, 'validation_failed']);
    expect(await refusal(member, { port: 3000, label: ' ' })).toEqual([400, 'validation_failed']);
    await setOrganization({ key: 'access.allowedPorts', value: ['8000-8999'] });
    expect(await refusal(member)).toEqual([422, 'not_allowed_by_policy']);
    expect(await refusal(member, { port: 8000 })).toBe(201);
    expect(await refusal(member, { port: 8000 })).toEqual([409, 'conflict']);
    await setOrganization({ key: 'access.portForwardingEnabled', value: false });
    expect(await refusal(member, { port: 8000 })).toEqual([422, 'not_allowed_by_policy']);
    await setOrganization({ key: 'access.portForwardingEnabled', value: true });
    await moveMachine(api, machine, ['idle_deadline']);
    expect(await refusal(member, { port: 8001 })).toEqual([409, 'machine_not_running']);

    const without = await startTestApi({ replicaOf: api });
    const { body } = await new TestBrowser(without.url, member.credentials['cookie'] ?? '').get<AccessState>(
      accessPath(sessionId),
    );
    expect(body.page).toEqual({ available: false, refusal: 'machine_not_running' });
    await without.close();
  });

  it('opens after a sign-in, for people who could open it themselves, and no longer once it is closed', async () => {
    const { sessionId, grant, cookie, origin } = await shown();
    const address = grant.address ?? '';
    const stranger = await api.browser('member2@example.test');
    // The same answer as for a page that does not exist.
    for (const browser of [admin, stranger]) {
      const { link } = await enter(browser, address);
      expect(link.status).toBe(404);
    }
    const unknown = await enter(member, 'http://3000-aaaaaaaaaaaaaaaa.ports.localhost:8080/');
    expect(unknown.link.status).toBe(404);
    // Another sign-in of the same person, and back to where the link led.
    const phone = await enter(await api.browser('member@example.test'), address, '/deep?x=1');
    expect(phone.answer).toMatchObject({ status: 303, headers: { location: '/deep?x=1' } });
    expect((await visit(`${origin}/`, { headers: { cookie: phone.cookie } })).status).toBe(200);
    const nobody = await visit(`${origin}/`, { headers: AS_PAGE });
    const signIn = await fetch(`${api.url}${new URL(nobody.headers.location ?? '').pathname}`, {
      redirect: 'manual',
    });
    expect(signIn.headers.get('location')).toMatch(/^\/auth\/login\?returnTo=%2Fapi%2Fv1%2Fpages%2F/);
    // Not to another site, whoever made the link.
    const evil = await member.fetch(
      'GET',
      `/api/v1/pages/${new URL(origin).host.split('.')[0] ?? ''}?path=${encodeURIComponent('//evil.test')}`,
    );
    expect(evil.headers.get('location')).not.toContain('evil');

    await setOrganization({ key: 'access.adminsMayOpen', value: true });
    const guest = await enter(admin, address);
    expect((await visit(`${origin}/`, { headers: { cookie: guest.cookie } })).status).toBe(200);
    expect((await auditOf(grant.id)).map(({ action }) => action)).toContain('access.page_visited');
    await setOrganization({ key: 'access.adminsMayOpen', value: false });
    await until(
      async () => (await visit(`${origin}/`, { headers: { cookie: guest.cookie } })).status === 401,
      'the guest to be shut out',
    );
    expect((await visit(`${origin}/`, { headers: { cookie } })).status).toBe(200);

    const { status, body } = await admin.call<AccessGrant>('DELETE', `${accessPath(sessionId)}/${grant.id}`);
    expect([status, body.endReason]).toEqual([200, 'ended_by_admin']);
    await until(
      async () => (await visit(`${origin}/`, { headers: { cookie } })).status === 401,
      'the page to be gone',
    );
    expect((await enter(member, address)).link.status).toBe(404);
    // The next one is at the same place, so that bookmarks and certificates go on.
    const { body: next } = await openPage(member, sessionId, { port: grant.port });
    expect(next.address).toBe(address);
  });

  it('is for everybody only where a setting says so, and until it is private again', async () => {
    const { sessionId } = await runningSession();
    const { port, seen } = await site();
    const { status, body } = await openPage(member, sessionId, { port, public: true });
    expect([status, body.error.code]).toEqual([422, 'not_allowed_by_policy']);
    const { body: grant } = await openPage(member, sessionId, { port });
    const change = (isPublic: boolean, browser = member) =>
      browser.call<AccessGrant & ErrorEnvelope>('PATCH', `${pagesPath(sessionId)}/${grant.id}`, {
        public: isPublic,
      });
    expect((await change(true)).status).toBe(422);
    await setOrganization({ key: 'access.publicPortsEnabled', value: true });
    expect((await change(true, admin)).status).toBe(403);
    const address = grant.address ?? '';
    expect((await visit(address)).status).toBe(401);
    expect((await change(true)).body).toMatchObject({ public: true, address });
    const anybody = async () => (await visit(address)).status;
    await until(async () => (await anybody()) === 200, 'the page to be public');
    // An API behind a public page may be asked by other sites, and does its own checks.
    const headers = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', origin: 'http://other.test' };
    expect((await visit(address, { headers })).status).toBe(200);
    expect(seen.at(-1)?.headers.origin).toBe('http://other.test');
    expect((await change(false)).body.public).toBe(false);
    await until(async () => (await anybody()) === 401, 'the page to be private');
    await change(true);
    await until(async () => (await anybody()) === 200, 'the page to be public');
    await setOrganization({ key: 'access.publicPortsEnabled', value: false });
    expect(await ending(grant.id)).toMatchObject({ reason: 'disabled', public: true });
    expect((await auditOf(grant.id)).map(({ action }) => action)).toEqual(
      expect.arrayContaining(['access.made_public', 'access.made_private']),
    );
  });

  it('gets a certificate, which nobody can have for names of their own', async () => {
    const { grant, sessionId } = await shown();
    const ask = async (domain: string) =>
      (await fetch(`${api.url}/internal/ports/certificate?domain=${domain}`)).status;
    const { hostname } = new URL(grant.address ?? '');
    expect(await ask(hostname)).toBe(200);
    expect(await ask(`x${hostname}`)).toBe(404);
    expect(await ask('3000-aaaaaaaaaaaaaaaa.ports.localhost')).toBe(404);
    expect(await ask('evil.test')).toBe(404);
    expect(await ask('')).toBe(404);
    await member.call('DELETE', `${accessPath(sessionId)}/${grant.id}`);
    await until(async () => (await ask(hostname)) === 404, 'the name to be gone');
  });

  it('goes on without the sign-in that opened it, but not for that browser', async () => {
    const browser = await api.browser('member@example.test');
    const { cookie, origin, grant } = await shown(browser);
    const phone = await enter(member, grant.address ?? '');
    await browser.post('/auth/logout');
    await until(
      async () => (await visit(`${origin}/`, { headers: { cookie } })).status === 401,
      'the browser to be shut out',
    );
    expect((await visit(`${origin}/`, { headers: { cookie: phone.cookie } })).status).toBe(200);
    expect((await grantRow(grant.id)).ended_at).toBeNull();
  });

  const pulls: [
    string,
    AccessEndReason,
    (at: { sessionId: string; machine: Machine; browser: TestBrowser }) => unknown,
  ][] = [
    ['the session ends', 'session_ended', ({ sessionId }) => member.post(`${ORG}/sessions/${sessionId}/end`)],
    ['the machine pauses', 'machine_paused', ({ machine }) => moveMachine(api, machine, ['idle_deadline'])],
    [
      'the port is no longer allowed',
      'disabled',
      () => setOrganization({ key: 'access.allowedPorts', value: ['1'] }),
    ],
  ];
  it.each(pulls)('ends at once when %s, with an answer that is still coming', async (_name, reason, pull) => {
    const browser = await api.browser('member@example.test');
    const { sessionId, machine } = await runningSession(browser);
    const { port } = await site((_asked, response) => {
      const ticker = setInterval(() => response.write('tick'), 20);
      response.on('close', () => {
        clearInterval(ticker);
      });
    });
    const { body: grant } = await openPage(browser, sessionId, { port });
    const { cookie, origin } = await enter(browser, grant.address ?? '');
    const asked = httpRequest(api.url, {
      headers: { host: new URL(origin).host, cookie },
      agent: false,
    }).end();
    const [response] = (await once(asked, 'response')) as [IncomingMessage];
    await once(response, 'data');
    const over = new Promise((resolve) =>
      response
        .on('close', resolve)
        .on('error', () => undefined)
        .resume(),
    );
    const pulledAt = performance.now();
    await pull({ sessionId, machine, browser });
    await over;
    expect(performance.now() - pulledAt).toBeLessThan(CUT_LIMIT_MS);
    expect((await visit(`${origin}/`, { headers: { cookie } })).status).toBe(401);
    expect(await ending(grant.id)).toMatchObject({ reason, connected: true, port });
  });

  it('is over when its time is, and leaves one trace without content', async () => {
    const { grant, cookie, origin, ticket } = await shown();
    await visit(`${origin}/hidden-path`, { headers: { cookie } });
    api.clock.advance(24 * 3_600);
    expect((await visit(`${origin}/`, { headers: { cookie } })).status).toBe(401);
    const quick = await startTestApi({ replicaOf: api, timings: { accessSweepMs: 50 } });
    expect(await ending(grant.id)).toMatchObject({ reason: 'expired', kind: 'page', label: 'Preview' });
    await quick.close();
    expect((await auditOf(grant.id)).map(({ action }) => action)).toEqual([
      'access.opened',
      'access.connected',
      'access.ended',
    ]);
    const connections = await api.db.owner
      .selectFrom('access_grants')
      .selectAll()
      .where('page_grant_id', '=', grant.id)
      .execute();
    expect(connections.length).toBeGreaterThan(0);
    const traces = JSON.stringify([await api.audit(), connections]) + api.logs.join('');
    const secrets = [cookie.split('.')[1], new URL(ticket).search.split('.')[1]];
    for (const hidden of ['hidden-path', ...secrets]) expect(traces).not.toContain(hidden);
  });
});

describe('the clocks of a machine', () => {
  const idleDeadline = async (sessionId: string) =>
    (await currentMachine(api, sessionId)).idleDeadlineAt.getTime();

  it('are moved by typing, not by an open terminal, its output or a port, and only the idle one', async () => {
    const quick = await startTestApi({ replicaOf: api, timings: { accessCheckMs: 50 } });
    const { sessionId, machine } = await runningSession(member, quick);
    const { viewer } = await open(member, sessionId, undefined, quick.url);
    const opened = await idleDeadline(sessionId);
    api.clock.advance(60);
    viewer.type('while :; do echo tick; sleep 0.02; done\r');
    await until(() => viewer.text.includes('tick\r\n'), 'output');
    // Typing is written down a little later, and must not be taken for what comes now.
    await until(async () => (await idleDeadline(sessionId)) > opened, 'the typing to count');
    const before = await idleDeadline(sessionId);
    const port = await open(member, sessionId, { kind: 'port', port: echoPort }, quick.url);
    api.clock.advance(60);
    port.viewer.type('traffic');
    await until(() => port.viewer.text === 'traffic', 'the echo');
    await sleep(300);
    expect(await idleDeadline(sessionId)).toBe(before);

    viewer.type('x');
    await until(async () => (await idleDeadline(sessionId)) >= before + 60_000, 'the idle deadline to move');
    const typed = await idleDeadline(sessionId);
    await setOrganization({ key: 'access.terminalInputIsActivity', value: false });
    api.clock.advance(60);
    viewer.type('x');
    await sleep(300);
    expect(await idleDeadline(sessionId)).toBe(typed);
    expect((await currentMachine(api, sessionId)).lifetimeDeadlineAt).toEqual(machine.lifetimeDeadlineAt);
    await quick.close();
  });
});

describe('several instances of the api', () => {
  it('work when each says where it is', async () => {
    // It has to know its address before it listens, so the address is that of a door in front of it.
    const door = createServer((near) => {
      const far = connect(Number(new URL(second.url).port), '127.0.0.1');
      near.on('error', () => undefined).on('close', () => far.destroy());
      far.on('error', () => undefined).on('close', () => near.destroy());
      near.pipe(far).pipe(near);
    }).listen(0, '127.0.0.1');
    await once(door, 'listening');
    const { port } = door.address() as AddressInfo;
    const second = await startTestApi({
      replicaOf: api,
      env: { YOKE_API_INSTANCE_URL: `http://127.0.0.1:${String(port)}` },
    });
    // The machine is connected to the first one, the browser to the second.
    const { sessionId } = await runningSession(member, api);
    const { viewer } = await open(member, sessionId, undefined, second.url);
    const shell = await chatter(viewer);
    await admin.post(`${ORG}/sessions/${sessionId}/end`);
    await setOrganization({ key: 'access.terminalEnabled', value: false });
    expect(['session_ended', 'disabled']).toContain(await viewer.ended());
    await until(() => alive(shell).length === 0, 'the shell to be gone');
    await second.close();
    door.close();
  });

  it('fail in words when the machine dials another one than the browser', async () => {
    const second = await startTestApi({ replicaOf: api });
    const { sessionId } = await runningSession(member, api);
    const { body } = await request(member, sessionId);
    const viewer = view(member, body, { url: second.url });
    expect(await viewer.ended()).toBe('machine_unreachable');
    expect(await ending(body.grant.id)).toMatchObject({ reason: 'machine_unreachable', connected: false });
    await second.close();
  });
});
