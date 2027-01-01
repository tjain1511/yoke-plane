import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ComputeAdapter, computeAdapters } from '@yoke/compute-adapters';
import type {
  AccessClientFrame,
  AccessEndReason,
  AccessOpened,
  AccessServerFrame,
  AccessState,
} from '@yoke/contracts';
import { RfbClient } from '@yoke/testing/rfb-client';
import { FAKE_PRESSED, FAKE_SCREEN, installFakeDesktop } from '@yoke/testing/vnc-server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, currentMachine } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const ORIGIN = 'http://127.0.0.1:5173';
const CONTEXT = { profile: { id: 'local', kind: 'local', config: {} }, credentials: {} };

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let baseDir: string;
let desktopDir: string;
let compute: ComputeAdapter;
const machines: string[] = [];
const sockets: WebSocket[] = [];

beforeAll(async () => {
  baseDir = await mkdtemp(join(tmpdir(), 'yoke-desktop-'));
  const programs = join(baseDir, 'programs');
  await installFakeDesktop(programs);
  // In the place of the installer and of Firefox.
  desktopDir = join(baseDir, 'run');
  await mkdir(join(desktopDir, 'user'), { recursive: true });
  for (const file of ['state', 'browser']) await writeFile(join(desktopDir, file), 'ready\n');
  const firefox = `#!/bin/sh
echo 'WebDriver BiDi listening on ws://127.0.0.1:44557' >&2
exec sleep 600
`;
  await writeFile(join(programs, 'firefox'), firefox, { mode: 0o755 });
  const PATH = `${programs}:${process.env['PATH'] ?? ''}`;
  compute = computeAdapters({
    local: {
      baseDir,
      runtimeEnv: { YOKE_HEARTBEAT_INTERVAL_MS: '100', YOKE_DESKTOP_DIR: desktopDir, PATH },
    },
  })('local');
  api = await startTestApi({ env: { YOKE_PLATFORM_ADMINS: 'admin@example.test' } });
  [admin, member] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
  ]);
});
afterAll(async () => {
  await api.close();
  await rm(baseDir, { recursive: true, force: true });
});
beforeEach(async () => {
  await api.db.owner.deleteFrom('settings_values').execute();
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const machineKey of machines.splice(0)) {
    await compute.destroy(CONTEXT, { machineKey, providerId: machineKey });
  }
});

async function runningSession(): Promise<string> {
  const { id: sessionId } = await api.createSession(member);
  const { machine, token } = await bootMachine(api, sessionId);
  const { machineKey } = machine;
  machines.push(machineKey);
  await compute.create(CONTEXT, { machineKey, lifetimeDeadlineAt: machine.lifetimeDeadlineAt });
  await compute.bootstrap(
    CONTEXT,
    { machineKey, providerId: machineKey },
    { controlPlaneUrl: api.url, token, runtimeVersion: 'test' },
  );
  await until(async () => (await currentMachine(api, sessionId)).access ?? undefined, 'the machine');
  return sessionId;
}

const accessPath = (sessionId: string) => `${ORG}/sessions/${sessionId}/access`;
const setOrganization = async (key: string, value: unknown) => {
  const body = { scope: 'organization', changes: [{ key, value }] };
  const answer = await admin.call('PUT', `${ORG}/settings`, body);
  if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
};

/** What the web app does: a VNC client on the stream of a grant, which can come back. */
class Viewer {
  readonly frames: AccessServerFrame[] = [];
  readonly client = new RfbClient((bytes) => {
    this.#socket.send(bytes);
  });
  received = 0;
  /** Reads on, but does not say so. */
  acknowledges = true;
  #socket: WebSocket;
  readonly #browser: TestBrowser;
  readonly #path: string;

  constructor(browser: TestBrowser, { streamPath, ticket }: AccessOpened) {
    this.#browser = browser;
    this.#path = streamPath;
    this.#socket = this.#connect(`ticket=${ticket}&flow=1`);
  }
  #connect(query: string): WebSocket {
    const socket = new WebSocket(`${api.url.replace(/^http/, 'ws')}${this.#path}?${query}`, {
      headers: { ...this.#browser.credentials, origin: ORIGIN },
    });
    sockets.push(socket);
    socket.on('error', () => undefined);
    socket.on('message', (data: Buffer, isBinary) => {
      if (!isBinary) {
        this.frames.push(JSON.parse(data.toString()) as AccessServerFrame);
        return;
      }
      this.received += data.length;
      this.client.receive(data);
      if (this.acknowledges) this.tell({ type: 'ack', bytes: this.received });
    });
    return socket;
  }
  tell(frame: AccessClientFrame) {
    this.#socket.send(JSON.stringify(frame));
  }
  drop() {
    this.#socket.terminate();
  }
  comeBack() {
    const ready = this.frames.findLast((frame) => frame.type === 'ready');
    const key = ready?.type === 'ready' ? ready.flow?.resumeKey : undefined;
    this.#socket = this.#connect(`resume=${key ?? ''}&from=${String(this.received)}`);
  }
  get readies(): number {
    return this.frames.filter(({ type }) => type === 'ready').length;
  }
  get reason(): AccessEndReason | undefined {
    return this.frames.flatMap((frame) => (frame.type === 'ended' ? [frame.reason] : []))[0];
  }
  sees = (colour: string) => until(() => this.client.shareOf(colour) === 1 || undefined, colour);
}

async function open(browser: TestBrowser, sessionId: string, viewOnly = false) {
  const body = { kind: 'desktop', viewOnly };
  const answer = await browser.call<AccessOpened>('POST', accessPath(sessionId), body);
  if (answer.status !== 201) throw new Error(JSON.stringify(answer.body));
  const viewer = new Viewer(browser, answer.body);
  await viewer.sees(FAKE_SCREEN.colour);
  return { viewer, grant: answer.body.grant };
}

/** What the commands on the machine do. */
async function askBrowser(request: object): Promise<string> {
  const socket = connect(join(desktopDir, 'user/browser.sock'));
  socket.write(`${JSON.stringify(request)}\n`);
  let answer = '';
  for await (const bytes of socket) answer += String(bytes);
  return answer;
}

describe('the browser of a desktop', () => {
  it('goes from the agent to a person and back, and the conversation says so', async () => {
    const sessionId = await runningSession();
    const browserOf = async () => (await currentMachine(api, sessionId)).browser;
    await until(async () => (await browserOf()) ?? undefined, 'the first report');
    expect(await askBrowser({ kind: 'open', text: 'https://example.test/login?code=secret' })).toBe('44557');
    const asking = askBrowser({ kind: 'ask', text: 'Please sign in' });
    await until(async () => (await browserOf())?.asked ?? undefined, 'the request');

    const { viewer } = await open(member, sessionId);
    viewer.tell({ type: 'hold', held: true });
    await until(async () => (await browserOf())?.held === true || undefined, 'the person');
    let isThrough = false;
    const using = askBrowser({ kind: 'use' }).then((answer) => {
      isThrough = true;
      return answer;
    });
    viewer.client.press(0x61);
    viewer.client.look(false);
    await until(() => viewer.client.updates > 1 || undefined, 'another picture');
    expect(isThrough).toBe(false);
    viewer.tell({ type: 'hold', held: false });
    expect(await Promise.all([asking, using])).toEqual(['done', '44557']);
    await until(async () => (await browserOf())?.held === false || undefined, 'the way back');

    const events = await api.db.owner
      .selectFrom('events')
      .select('payload')
      .where('session_id', '=', sessionId)
      .where('type', '=', 'browser.changed')
      .orderBy('seq')
      .execute();
    const news = events.map(({ payload }) => (payload as { news: string | null }).news);
    expect(news.filter(Boolean)).toEqual(['opened', 'asked']);
    expect(JSON.stringify(events)).not.toContain('secret');
  });

  it('is free again when the person is gone', async () => {
    const sessionId = await runningSession();
    const { viewer } = await open(member, sessionId);
    viewer.tell({ type: 'hold', held: true });
    await until(
      async () => (await currentMachine(api, sessionId)).browser?.held === true || undefined,
      'the person',
    );
    const using = askBrowser({ kind: 'use' });
    viewer.tell({ type: 'close' });
    expect(await using).toBe('44557');
  });
});

describe('a desktop through the platform', () => {
  it('is shown and used, and leaves a trace of who and how', async () => {
    const sessionId = await runningSession();
    const state = await member.get<AccessState>(accessPath(sessionId));
    expect(state.body.desktop).toEqual({
      available: true,
      refusal: null,
      mayDrive: true,
      watchFirst: false,
    });
    const { viewer, grant } = await open(member, sessionId);
    expect(grant).toMatchObject({ kind: 'desktop', port: null, viewOnly: false, clipboard: true });
    expect(viewer.frames).toMatchObject([{ type: 'preparing', step: 'starting' }, { type: 'ready' }]);
    viewer.client.look();
    viewer.client.press(0x61);
    await viewer.sees(FAKE_PRESSED);
    viewer.tell({ type: 'close' });
    const ended = await until(async () => {
      const entries = await api.audit();
      return entries.find(
        ({ action, detail }) =>
          action === 'access.ended' && (detail as { grantId?: string }).grantId === grant.id,
      );
    }, 'the end in the audit log');
    expect(ended.detail).toMatchObject({
      kind: 'desktop',
      viewOnly: false,
      clipboard: true,
      reason: 'closed',
    });
  });

  it('comes back after a break without a missing byte', async () => {
    const { viewer } = await open(member, await runningSession());
    viewer.drop();
    viewer.comeBack();
    await until(() => viewer.readies === 2 || undefined, 'the way back');
    viewer.client.look();
    viewer.client.press(0x61);
    await viewer.sees(FAKE_PRESSED);
  });

  it('waits for a browser that does not keep up', async () => {
    const { viewer } = await open(member, await runningSession());
    viewer.acknowledges = false;
    // Each is a quarter of a megabyte, and all together are far more than what may be on its way.
    for (let count = 0; count < 60; count++) viewer.client.look(false);
    let before = -1;
    await until(() => {
      const isStill = viewer.received === before && viewer.received > 1_000_000;
      before = viewer.received;
      return isStill || undefined;
    }, 'the stream to stop');
    expect(viewer.client.updates).toBeLessThan(40);
    viewer.acknowledges = true;
    viewer.tell({ type: 'ack', bytes: viewer.received });
    await until(() => viewer.client.updates === 61 || undefined, 'all of it');
  });

  it('ends at once for each reason to end', async () => {
    const sessionId = await runningSession();
    const revoked = await open(member, sessionId);
    await member.call('DELETE', `${accessPath(sessionId)}/${revoked.grant.id}`);
    expect(await until(() => revoked.viewer.reason, 'the end')).toBe('ended_by_user');

    const clipboard = await open(member, sessionId);
    const watching = await open(member, sessionId, true);
    await setOrganization('access.desktopClipboard', false);
    expect(await until(() => clipboard.viewer.reason, 'the end')).toBe('disabled');
    expect(watching.viewer.reason).toBeUndefined();
    await setOrganization('access.desktopEnabled', false);
    expect(await until(() => watching.viewer.reason, 'the end')).toBe('disabled');
    const refused = await member.call('POST', accessPath(sessionId), { kind: 'desktop' });
    expect(refused).toMatchObject({ status: 422, body: { error: { code: 'not_allowed_by_policy' } } });
  });

  it('is only watched by others, where that is allowed', async () => {
    const sessionId = await runningSession();
    const ask = (viewOnly: boolean) =>
      admin.call('POST', accessPath(sessionId), { kind: 'desktop', viewOnly });
    expect((await ask(true)).status).toBe(403);
    await setOrganization('access.desktopWatching', true);
    expect((await ask(false)).status).toBe(403);
    const { viewer, grant } = await open(admin, sessionId, true);
    expect(grant).toMatchObject({ viewOnly: true, clipboard: false });
    viewer.client.press(0x61);
    viewer.client.look(false);
    await until(() => viewer.client.updates === 2 || undefined, 'another picture');
    expect(viewer.client.shareOf(FAKE_SCREEN.colour)).toBe(1);
  });
});
