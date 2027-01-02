import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { AgentChoice, ToolRule, TurnEvent, TurnPlugin, TurnSkill } from '@yoke/contracts';
import { getHarnessAdapter, registeredHarnessKinds, type HarnessAdapter } from '@yoke/harness-adapters';
import { OAuthMcpServer } from '@yoke/harness-adapters/testing/oauth-mcp';
import {
  FakeControlPlane,
  type FakeControlPlaneOptions,
  type ImageRequestFrame,
  type PluginRequestFrame,
  type SkillRequestFrame,
} from '@yoke/testing/control-plane';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from './config.ts';
import { runtimeUrl } from './connection.ts';
import type { Desktop } from './desktop/desktop.ts';
import { createLogger } from './logger.ts';
import { Redactor } from './redactor.ts';
import { Runtime, type RuntimeOptions } from './runtime.ts';

const TOKEN = 'synthetic-runtime-token-0001';
const turnIds = Array.from({ length: 3 }, (_, i) => `0193f3a0-0000-7000-8000-00000000000${String(i)}`);
const [T1 = '', T2 = '', T3 = ''] = turnIds;

const CHOICE: AgentChoice = {
  ...{ model: 'fake-deep', reasoningEffort: null, permissionMode: 'ask' },
  toolRules: [],
};

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startPlane(options?: FakeControlPlaneOptions): Promise<FakeControlPlane> {
  const plane = await FakeControlPlane.start(options);
  cleanups.push(() => plane.close());
  return plane;
}

async function startRuntime(plane: FakeControlPlane, options: Partial<RuntimeOptions> = {}) {
  const workdir = await mkdtemp(join(tmpdir(), 'yoke-runtime-'));
  const redactor = new Redactor();
  redactor.remember('runtime-token', [TOKEN]);
  const logs: string[] = [];
  const runtime = new Runtime({
    controlPlaneUrl: plane.url,
    token: TOKEN,
    runtimeVersion: 'test',
    workdir,
    harnesses: registeredHarnessKinds(),
    access: ['port'],
    getAdapter: getHarnessAdapter,
    redactor,
    log: createLogger('trace', redactor, (line) => logs.push(line)),
    heartbeatIntervalMs: 30,
    backoff: { minMs: 10, maxMs: 50 },
    interruptGraceMs: 200,
    stopGraceMs: 200,
    ...options,
  });
  runtime.start();
  cleanups.push(async () => {
    await runtime.stop('test over');
    await rm(workdir, { recursive: true, force: true });
  });
  await plane.waitForConnection();
  return { runtime, workdir, logs };
}

const events = (frames: { event: TurnEvent }[]) => frames.map((f) => f.event);
const reply = (frames: { event: TurnEvent }[]) =>
  events(frames).flatMap((e) => (e.type === 'message.completed' ? [e.text] : []));
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** An adapter that behaves in ways the fake harness never does. */
const scripted = (run: HarnessAdapter['run']): Partial<RuntimeOptions> => ({
  getAdapter: () => ({ ...getHarnessAdapter('fake'), run }),
});

describe('configuration', () => {
  it('names missing variables, never values, and derives the socket address', () => {
    expect(() =>
      loadConfig({ YOKE_CONTROL_PLANE_URL: 'ftp://x', YOKE_RUNTIME_TOKEN: 'tooshort', YOKE_WORKDIR: '/w' }),
    ).toThrow(/^(?![^]*tooshort)[^]*YOKE_CONTROL_PLANE_URL[^]*YOKE_RUNTIME_TOKEN/);
    expect(runtimeUrl('https://plane.test/base/', 'connect')).toBe(
      'wss://plane.test/base/runtime/v1/connect',
    );
    expect(runtimeUrl('http://api:8080', 'connect')).toBe('ws://api:8080/runtime/v1/connect');
  });
});

describe('the shared browser', () => {
  const DISPLAYED = { DISPLAY: ':7', BROWSER: '/run/yoke-desktop/user/open' };
  const desktop = (told: string[] = []) => {
    const fake: Partial<Desktop> = {
      shellEnv: DISPLAYED,
      offersBrowser: true,
      browserPort: undefined,
      isOffered: true,
      browserState: undefined,
      onBrowserChange: () => undefined,
      letAgentBrowse: () => undefined,
      turnStarted: () => void told.push('started'),
      turnEnded: () => void told.push('ended'),
      close: () => Promise.resolve(),
    };
    return fake as Desktop;
  };

  it('is announced once in each session of the harness, and never in front of a command', async () => {
    const notes: (string | undefined)[] = [];
    const plane = await startPlane();
    await startRuntime(plane, {
      desktop: desktop(),
      ...scripted(async function* ({ note }) {
        notes.push(note);
        yield await Promise.resolve({ type: 'turn.completed', ok: true, denied: [] });
      }),
    });
    const turns = [
      ['/compact', 'h1'],
      ['not with this setting', 'h1'],
      ['go', 'h1'],
      ['go on', 'h1'],
      ['another session', null],
    ] as const;
    for (const [index, [input, harnessSessionId]] of turns.entries()) {
      const id = `0193f3a0-0000-7000-8000-00000000001${String(index)}`;
      plane.startTurn(id, input, { harnessSessionId, agentBrowser: input !== 'not with this setting' });
      await plane.turnEnd(id);
    }
    const told = expect.stringMatching(/^\[Environment of this session.*agent-browser.*\]$/) as string;
    expect(notes).toEqual([undefined, undefined, told, undefined, told]);
  });

  it('reaches the harness as plain variables, which are not masked like secrets', async () => {
    const seen: unknown[] = [];
    const told: string[] = [];
    const plane = await startPlane();
    await startRuntime(plane, {
      desktop: desktop(told),
      ...scripted(async function* ({ env, secretEnv }) {
        seen.push(env, secretEnv);
        yield await Promise.resolve({ type: 'turn.completed', ok: true, denied: [] });
      }),
    });
    plane.startTurn(T1, 'go', { secretEnv: { NAME: 'synthetic-value' } });
    await plane.turnEnd(T1);
    expect(seen).toEqual([expect.objectContaining(DISPLAYED), { NAME: 'synthetic-value' }]);
    // The tool of the agent may stay attached between the two.
    await vi.waitFor(() => {
      expect(told).toHaveLength(2);
    });
    expect(told).toEqual(['started', 'ended']);
  });
});

describe('turns', () => {
  it('shakes hands, then streams a turn in order without gaps', async () => {
    const plane = await startPlane();
    await startRuntime(plane);
    expect(plane.received[0]?.frame).toEqual({
      type: 'hello',
      protocol: 1,
      token: TOKEN,
      runtimeVersion: 'test',
      harnesses: ['fake', 'claude-code', 'codex', 'antigravity'],
      access: ['port'],
      images: true,
      activities: true,
      messages: true,
      workspace: 3,
      skills: true,
      plugins: true,
      repositories: true,
      connectors: true,
      environment: true,
    });

    plane.startTurn(T1, 'one two three');
    const frames = await plane.turnEnd(T1);
    expect(frames.map((f) => f.seq)).toEqual(range(1, frames.length));
    expect(events(frames).map((e) => (e.type === 'message.delta' ? e.text : e.type))).toEqual([
      'session.started',
      'Echo:',
      ' one',
      ' two',
      ' three',
      'message.completed',
      'turn.completed',
    ]);
  });

  it('passes on the model of a turn, and takes a missing one for the default', async () => {
    const plane = await startPlane();
    await startRuntime(plane);
    plane.startTurn(T1, '/model', { model: 'fake-deep', reasoningEffort: 'high' });
    expect(reply(await plane.turnEnd(T1))).toEqual(['Model: fake-deep, effort: high']);
    plane.startTurn(T2, '/model');
    expect(reply(await plane.turnEnd(T2))).toEqual(['Model: default, effort: default']);
  });

  it('takes a message for the turn that runs, and stops its main agent alone', async () => {
    const messageId = '0193f3a0-0000-7000-8000-0000000000aa';
    const seen: string[] = [];
    const plane = await startPlane({
      onEvent: ({ turnId, seq, event }, p) => {
        p.ack(turnId, seq);
        if (event.type === 'activity.started') {
          p.send({ type: 'turn.interrupt', turnId, keepBackground: true });
          p.send({
            type: 'activity.message',
            turnId,
            activityId: 'agent-1',
            messageId: T2,
            text: 'Be quick',
          });
        }
        if (event.type === 'agent.state') {
          seen.push(event.stopped ? 'stopped' : event.state);
          if (event.stopped) {
            p.send({ type: 'turn.message', turnId, messageId, text: 'Something else', choice: CHOICE });
          }
        }
        if (event.type === 'message.taken') seen.push(event.messageId);
        if (event.type === 'activity.message') seen.push(event.text);
      },
    });
    await startRuntime(plane);
    plane.startTurn(T1, '/agent {"title":"Look","do":[{"wait":1},"one"]}\n/slow 600');
    await plane.turnEnd(T1);
    expect(seen[0]).toBe('stopped');
    expect(seen).toContain(messageId);
    expect(seen).toContain('Told: Be quick');
  });

  it('stops one activity', async () => {
    const plane = await startPlane({
      onEvent: ({ turnId, seq, event }, p) => {
        p.ack(turnId, seq);
        if (event.type !== 'agent.state') return;
        // The first is for another turn, and does nothing.
        p.send({ type: 'activity.stop', turnId: T3, activityId: 'command-1' });
        p.send({ type: 'activity.stop', turnId, activityId: 'command-1' });
      },
    });
    await startRuntime(plane);
    plane.startTurn(T1, '/background {"command":"pnpm dev","seconds":600}');
    const ended = events(await plane.turnEnd(T1)).filter((e) => e.type === 'activity.ended');
    expect(ended).toMatchObject([{ ending: 'stopped' }]);
  });

  it('gives a message its images and its choice, while a command and an agent go on', async () => {
    const image = Buffer.from('a picture');
    const messageId = '0193f3a0-0000-7000-8000-0000000000ab';
    let sent = false;
    const plane = await startPlane({
      onEvent: ({ turnId, seq, event }, p) => {
        p.ack(turnId, seq);
        if (event.type !== 'agent.state' || event.state !== 'waiting' || sent) return;
        sent = true;
        const item = {
          ...{ id: T3, name: 'a.png', mediaType: 'image/png' as const, bytes: image.length },
          ...{ width: 1, height: 1 },
        };
        const images = { turnId: T2, items: [item] };
        p.send({ type: 'turn.message', turnId, messageId, text: '/images\n/model', images, choice: CHOICE });
      },
      onImage: (frame, p) => {
        expect(frame).toMatchObject({ turnId: T2, attachmentId: T3 });
        const result = { ok: true as const, data: image.toString('base64') };
        p.send({ type: 'image.result', requestId: frame.requestId, result });
      },
    });
    await startRuntime(plane);
    plane.startTurn(
      T1,
      '/background {"command":"pnpm dev","seconds":3}\n/agent {"title":"Look","do":[{"wait":2},"one"]}',
    );
    const told = events(await plane.turnEnd(T1));
    const ends = told.flatMap((event) => (event.type === 'activity.ended' ? [event.ending] : []));
    expect(ends).toEqual(['finished', 'finished']);
    const texts = told.flatMap((event) => (event.type === 'message.completed' ? [event.text] : []));
    expect(texts.join()).toContain('image/png');
    expect(texts).toContain('Model: fake-deep, effort: default');
  });

  it('relays approvals and honours tool rules', async () => {
    const decisions: Record<string, 'allow' | 'deny'> = { write: 'allow', merge: 'deny' };
    const plane = await startPlane({
      onEvent: ({ turnId, seq, event }, p) => {
        p.ack(turnId, seq);
        if (event.type !== 'approval.required') return;
        const decision = decisions[event.tool] ?? 'deny';
        p.send({ type: 'approval.resolve', turnId, approvalId: event.approvalId, decision });
      },
    });
    await startRuntime(plane);
    const toolRules: ToolRule[] = [
      { server: 'github', tool: 'read', effect: 'allow' },
      { server: 'github', tool: 'write', effect: 'ask' },
      { server: 'github', tool: 'merge', effect: 'ask' },
      { server: 'github', tool: 'delete', effect: 'deny' },
    ];
    const input = ['read', 'write', 'merge', 'delete', 'other'].map((t) => `/tool github ${t} {}`).join('\n');
    plane.startTurn(T1, input, { toolRules });
    const all = events(await plane.turnEnd(T1));
    expect(all.flatMap((e) => (e.type === 'approval.required' ? [e.tool] : []))).toEqual(['write', 'merge']);
    expect(all.flatMap((e) => (e.type === 'tool.completed' ? [e.text ?? e.error] : []))).toEqual([
      'github:read:{}',
      'github:write:{}',
      'declined by user',
      'denied by policy',
      'denied by policy',
    ]);
    expect(all.at(-1)).toMatchObject({
      type: 'turn.completed',
      ok: true,
      denied: ['github/merge', 'github/delete', 'github/other'],
    });
  });

  it('interrupts a slow turn and reports work in heartbeats only while it runs', async () => {
    const plane = await startPlane();
    await startRuntime(plane);
    plane.startTurn(T1, '/slow 30');
    // More than the one sent when the turn starts, so the periodic heartbeat reports it too.
    const working = () => plane.heartbeats.filter((h) => h.working && h.activeTurnId === T1);
    await plane.waitFor(() => working().length >= 3, 'working heartbeats');
    plane.send({ type: 'turn.interrupt', turnId: T1 });
    const frames = await plane.turnEnd(T1);
    expect(frames.at(-1)?.event).toEqual({ type: 'turn.failed', error: 'interrupted' });
    const seen = plane.heartbeats.length;
    await plane.waitFor(() => plane.heartbeats.length >= seen + 3, 'idle heartbeats');
    expect(plane.heartbeats.at(-1)).toEqual({ type: 'heartbeat', working: false, activeTurnId: null });
  });

  it('runs a repeated turn.start once and refuses a second turn meanwhile', async () => {
    const plane = await startPlane();
    await startRuntime(plane);
    plane.startTurn(T1, '/slow 0.3');
    plane.startTurn(T1, '/slow 0.3');
    plane.startTurn(T2, 'too early');
    expect(events(await plane.turnEnd(T2))).toEqual([
      { type: 'turn.failed', error: 'another turn is already running' },
    ]);
    const frames = await plane.turnEnd(T1);
    plane.startTurn(T1, 'again');
    plane.startTurn(T3, 'next');
    await plane.turnEnd(T3);
    expect(plane.events(T1)).toHaveLength(frames.length);
    expect(frames.map((f) => f.seq)).toEqual(range(1, frames.length));
  });

  it('closes a turn whose adapter throws, ends early, or ignores an interrupt', async () => {
    const plane = await startPlane();
    await startRuntime(
      plane,
      scripted(async function* (turn) {
        yield { type: 'message.delta', text: 'x' };
        if (turn.input === 'throw') throw new Error('harness crashed');
        if (turn.input === 'hang') yield await new Promise<never>(() => undefined);
      }),
    );
    plane.startTurn(T1, 'throw');
    expect((await plane.turnEnd(T1)).at(-1)?.event).toEqual({
      type: 'turn.failed',
      error: 'harness crashed',
    });
    plane.startTurn(T2, 'end');
    expect((await plane.turnEnd(T2)).at(-1)?.event).toEqual({
      type: 'turn.failed',
      error: 'the harness ended without a result',
    });
    plane.startTurn(T3, 'hang');
    await plane.waitFor(() => plane.events(T3).length === 1, 'the first event');
    plane.send({ type: 'turn.interrupt', turnId: T3 });
    expect((await plane.turnEnd(T3)).at(-1)?.event).toEqual({ type: 'turn.failed', error: 'interrupted' });
  });
});

describe('delivery', () => {
  // Small limits put most of the turn on disk, so both parts of the spool are covered.
  it.each([
    ['memory', undefined],
    ['disk', { memoryBytes: 300, diskBytes: 1_000_000 }],
  ])('resends everything after the last acknowledgement on a new connection (%s)', async (_, spoolLimits) => {
    const plane = await startPlane({
      onEvent: ({ turnId, seq }, p) => {
        // On the first connection, acknowledge up to 3 and cut it at 6.
        if (p.connections > 1 || seq <= 3) p.ack(turnId, seq);
        else if (seq === 6) p.drop();
      },
    });
    const { workdir } = await startRuntime(plane, {
      ...(spoolLimits && { spoolLimits }),
      // Long enough for the turn to go on while disconnected.
      backoff: { minMs: 600, maxMs: 600 },
    });
    plane.startTurn(T1, '/slow 1.5');
    const all = await plane.turnEnd(T1);
    expect(plane.events(T1, 1).map((f) => f.seq)).toEqual(range(1, 6));
    const resent = plane.events(T1, 2);
    expect(resent.map((f) => f.seq)).toEqual(range(4, all.at(-1)?.seq ?? 0));
    expect(resent.at(-1)?.event.type).toBe('turn.completed');
    const text = events([...plane.events(T1, 1).slice(0, 3), ...resent])
      .flatMap((e) => (e.type === 'message.delta' ? [e.text] : []))
      .join('');
    expect([text]).toEqual(reply(resent));

    // Nothing is kept once everything is acknowledged.
    const spool = () => readdir(join(workdir, '.yoke', 'spool')).catch(() => []);
    await expect.poll(spool).toEqual([]);
  });

  it('slows the harness down instead of dropping events when the spool is full', async () => {
    let produced = 0;
    let acknowledge = false;
    const plane = await startPlane({
      onEvent: ({ turnId, seq }, p) => {
        if (acknowledge) p.ack(turnId, seq);
      },
    });
    await startRuntime(plane, {
      spoolLimits: { memoryBytes: 500, diskBytes: 500 },
      // eslint-disable-next-line @typescript-eslint/require-await
      ...scripted(async function* () {
        for (; produced < 100; produced++) yield { type: 'message.delta', text: String(produced) };
        yield { type: 'turn.completed', ok: true, denied: [] };
      }),
    });
    plane.startTurn(T1, 'go');
    await plane.waitFor(() => plane.heartbeats.length > 10, 'some time to pass');
    expect(produced).toBeLessThan(20);
    acknowledge = true;
    plane.ack(T1, plane.events(T1).length);
    const frames = await plane.turnEnd(T1);
    expect(frames.map((f) => f.seq)).toEqual(range(1, 101));
  });
});

describe('restore', () => {
  it('recalls on a new machine only what the restore text contains', async () => {
    const plane = await startPlane();
    const first = await startRuntime(plane);
    plane.startTurn(T1, '/remember color=blue\n/recall color');
    expect(reply(await plane.turnEnd(T1))).toEqual(['Remembered color', 'blue']);
    await first.runtime.stop('replaced');

    const second = await startPlane();
    await startRuntime(second);
    second.startTurn(T2, '/recall color');
    expect(reply(await second.turnEnd(T2))).toEqual(['UNKNOWN']);
    second.startTurn(T3, '/recall color', {
      restore: { text: 'User: /remember color=blue\nAssistant: Remembered color', omittedMessages: 0 },
    });
    expect(reply(await second.turnEnd(T3))).toEqual(['blue']);
  });
});

describe('secrets', () => {
  const SECRET = 'synthetic "secret" \\ value-42';
  const inFiles = async (dir: string): Promise<string> => {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    const files = entries.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
    return (await Promise.all(files.map((file) => readFile(file, 'utf8')))).join('\n');
  };
  const leaks = (text: string) =>
    [SECRET, JSON.stringify(SECRET).slice(1, -1), TOKEN].filter((value) => text.includes(value));

  it('passes them to the harness for one turn and nowhere else', async () => {
    const plane = await startPlane();
    const { workdir, logs } = await startRuntime(plane);
    plane.startTurn(T1, '/env API_KEY\n/env OTHER\n/remember a=b', { secretEnv: { API_KEY: SECRET } });
    expect(reply(await plane.turnEnd(T1)).slice(0, 2)).toEqual(['set', 'unset']);
    plane.startTurn(T2, '/env API_KEY');
    const second = await plane.turnEnd(T2);
    expect(reply(second)).toEqual(['unset']);
    const files = await inFiles(workdir);
    expect(files).toContain('"a":"b"');
    expect(logs.length).toBeGreaterThan(3);
    expect(leaks(logs.join('') + files + JSON.stringify([...plane.events(T1), ...second]))).toEqual([]);
  });

  it('removes them from events, spool files and logs even if a harness leaks them', async () => {
    // Nothing is acknowledged, so the spool files are still there to be searched.
    const plane = await startPlane({ onEvent: () => undefined });
    const { workdir, logs } = await startRuntime(plane, {
      spoolLimits: { memoryBytes: 1, diskBytes: 1_000_000 },
      // eslint-disable-next-line @typescript-eslint/require-await
      ...scripted(async function* (turn) {
        const secret = turn.secretEnv['API_KEY'] ?? '';
        yield { type: 'message.delta', text: `it is ${secret}!` };
        yield { type: 'tool.requested', callId: '1', server: 's', tool: 't', args: { [secret]: [secret] } };
        throw new Error(`bad key ${secret}`);
      }),
    });
    plane.startTurn(T1, 'leak', { secretEnv: { API_KEY: SECRET } });
    const frames = await plane.turnEnd(T1);
    expect(events(frames)[0]).toEqual({ type: 'message.delta', text: 'it is [redacted]!' });
    expect(frames.at(-1)?.event).toEqual({ type: 'turn.failed', error: 'bad key [redacted]' });
    const files = await inFiles(workdir);
    expect(files).toContain('[redacted]');
    expect(logs.join('')).toContain('bad key [redacted]');
    expect(leaks(logs.join('') + files + JSON.stringify(frames))).toEqual([]);
  });

  it('serves current values to the turn, and masks those too', async () => {
    const LATER = 'synthetic-later-value';
    const plane = await startPlane({
      onEvent: () => undefined,
      onCredentials: ({ turnId, requestId, kind }, p) => {
        const values = kind === 'aws' ? { AWS_SESSION_TOKEN: LATER } : { API_KEY: LATER };
        const result = { ok: true, values, expiresAt: null } as const;
        p.send({ type: 'credentials.result', turnId, requestId, result });
      },
    });
    let env: Readonly<Record<string, string>> = {};
    const read = async (path: string) =>
      (await fetch(path, { headers: { authorization: env['YOKE_CREDENTIALS_TOKEN'] ?? '' } })).text();
    const { workdir, logs } = await startRuntime(plane, {
      spoolLimits: { memoryBytes: 1, diskBytes: 1_000_000 },
      ...scripted(async function* (turn) {
        env = turn.secretEnv;
        yield { type: 'message.delta', text: await read(env['YOKE_CREDENTIALS_URL'] ?? '') };
        yield {
          type: 'message.delta',
          text: `${turn.secretEnv['API_KEY'] ?? ''} ${env['YOKE_CREDENTIALS_TOKEN'] ?? ''}`,
        };
        yield { type: 'turn.completed', ok: true, denied: [] };
      }),
    });
    plane.startTurn(T1, 'x', { secretEnv: { API_KEY: SECRET }, credentials: { aws: false } });
    const frames = await plane.turnEnd(T1);
    expect(events(frames).slice(0, 2)).toEqual([
      { type: 'message.delta', text: '{"values":{"API_KEY":"[redacted]"},"expiresAt":null}' },
      { type: 'message.delta', text: '[redacted] [redacted]' },
    ]);
    const written = logs.join('') + (await inFiles(workdir)) + JSON.stringify(frames);
    expect(leaks(written)).toEqual([]);
    expect(written).not.toContain(LATER);
    expect(env['AWS_CONTAINER_CREDENTIALS_FULL_URI']).toBeUndefined();
    // Nobody listens there once the turn is over.
    await expect(read(env['YOKE_CREDENTIALS_URL'] ?? '')).rejects.toThrow();
  });

  it('gives the harness access to a connector, and another one when that is refused', async () => {
    const server = new OAuthMcpServer();
    cleanups.push(() => {
      server.stop();
      return Promise.resolve();
    });
    const designs = { name: 'designs', url: await server.start() };
    const { serverSignIns } = getHarnessAdapter('fake');
    if (!serverSignIns) throw new Error('no sign-ins');
    const signIn = await serverSignIns.start(designs, { home: '/nowhere' });
    let credential = await signIn.finish(await server.agree(signIn.authorizationUrl));
    const asked: unknown[] = [];
    const plane = await startPlane({
      onEvent: ({ turnId, event }, p) => {
        // Nothing is acknowledged, so the spool files can be searched. The answer is for the next call too.
        if (event.type !== 'approval.required') return;
        const toolRules: ToolRule[] = [{ server: 'designs', tool: '*', effect: 'allow' }];
        const { approvalId } = event;
        p.send({ type: 'approval.resolve', turnId, approvalId, decision: 'allow', toolRules });
      },
      onConnector: ({ requestId, connectorId, version, refused }, p) => {
        asked.push({ connectorId, version, refused });
        void serverSignIns.renew(designs, credential, { home: '/nowhere' }).then((renewed) => {
          credential = renewed;
          const answer = { version: version + 1, credential: serverSignIns.forMachine(renewed) };
          const result = { ok: true, ...answer, expiresAt: null } as const;
          p.send({ type: 'connector.result', requestId, result });
        });
      },
    });
    const { workdir, logs } = await startRuntime(plane, {
      spoolLimits: { memoryBytes: 1, diskBytes: 1_000_000 },
    });
    const connectors = [
      { id: T3, ...designs, credential: serverSignIns.forMachine(credential), version: 4, expiresAt: null },
    ];
    server.expire();
    plane.startTurn(T1, '/tool designs stamp {"text":"a"}\n/tool designs stamp {"text":"b"}', {
      connectors,
      toolRules: [{ server: 'designs', tool: '*', effect: 'ask' }],
    });
    const frames = await plane.turnEnd(T1);
    expect(asked).toEqual([{ connectorId: T3, version: 4, refused: true }]);
    const seen = events(frames);
    expect(seen.filter(({ type }) => type === 'approval.required')).toHaveLength(1);
    expect(seen.flatMap((e) => (e.type === 'tool.completed' ? [e.text] : []))).toEqual([
      'signed-in:{"text":"a"}',
      'signed-in:{"text":"b"}',
    ]);
    expect(seen.filter(({ type }) => type === 'connectors.reported')).toEqual([
      { type: 'connectors.reported', missing: [] },
    ]);
    const written = logs.join('') + (await inFiles(workdir)) + JSON.stringify(frames);
    expect(written).not.toMatch(/(access|refresh)-[0-9a-f]{8}-/);
  });

  it('opens no endpoint for a session without bindings', async () => {
    const plane = await startPlane();
    await startRuntime(plane);
    plane.startTurn(T1, '/env YOKE_CREDENTIALS_URL\n/refresh API_KEY');
    expect(reply(await plane.turnEnd(T1))).toEqual(['unset', 'no credentials endpoint']);
  });

  it('does not log the content of an invalid frame', async () => {
    const plane = await startPlane();
    const { logs } = await startRuntime(plane);
    plane.startTurn('not-a-uuid', 'x', { secretEnv: { API_KEY: SECRET } });
    await plane.waitFor(() => logs.join('').includes('received an invalid frame'), 'the log line');
    expect(leaks(logs.join(''))).toEqual([]);
  });
});

describe('images of a message', () => {
  const image = (name: string, bytes: number) => ({
    ...{ id: crypto.randomUUID(), name, mediaType: 'image/png' as const, bytes, width: 1, height: 1 },
  });
  const content = (bytes: number) => Buffer.alloc(bytes, 'pixels');
  /** Answers with at most `size` bytes at a time. */
  const answer = ({ requestId, offset }: ImageRequestFrame, plane: FakeControlPlane, size = 10) => {
    const data = content(25)
      .subarray(offset, offset + size)
      .toString('base64');
    plane.send({ type: 'image.result', requestId, result: { ok: true, data } });
  };
  const leftIn = (workdir: string) => readdir(join(workdir, '.yoke', 'images')).catch(() => []);

  it('are fetched in parts into files of the turn, which are gone after it', async () => {
    const asked: number[] = [];
    const plane = await startPlane({
      onImage: (frame, p) => {
        asked.push(frame.offset);
        answer(frame, p);
      },
    });
    let seen: unknown;
    const { workdir } = await startRuntime(plane, {
      ...scripted(async function* (turn) {
        const [file, second] = turn.images ?? [];
        seen = {
          file: file && { ...file, path: relative(workdir, file.path) },
          content: await readFile(file?.path ?? '', 'utf8'),
          mode: ((await stat(file?.path ?? '')).mode & 0o777).toString(8),
          second: second?.name,
        };
        yield { type: 'turn.completed', ok: true, denied: [] };
      }),
    });
    const name = '../../etc/passwd.png';
    plane.startTurn(T1, '', { images: [image(name, 25), image('b.png', 25)] });
    expect(events(await plane.turnEnd(T1)).at(-1)).toMatchObject({ type: 'turn.completed' });
    expect(asked).toEqual([0, 10, 20, 0, 10, 20]);
    expect(seen).toEqual({
      file: { path: join('.yoke', 'images', T1, 'image-1.png'), name, mediaType: 'image/png', bytes: 25 },
      content: content(25).toString(),
      mode: '600',
      second: 'b.png',
    });
    expect(await leftIn(workdir)).toEqual([]);
  });

  it('are asked for again after the connection was lost', async () => {
    let dropped = false;
    const plane = await startPlane({
      onImage: (frame, p) => {
        if (frame.offset === 10 && !dropped) {
          dropped = true;
          p.drop();
        } else answer(frame, p);
      },
    });
    await startRuntime(plane);
    plane.startTurn(T1, '', { images: [image('a.png', 25)] });
    expect(reply(await plane.turnEnd(T1))).toEqual([expect.stringMatching(/^Images: 1 .*25 bytes/)]);
    expect(plane.connections).toBe(2);
  });

  it('end the turn with a sentence when they cannot be had', async () => {
    const plane = await startPlane({
      onImage: ({ requestId, turnId }, p) => {
        const result =
          turnId === T1
            ? { ok: false as const, error: 'the image is gone' }
            : { ok: true as const, data: content(26).toString('base64') };
        p.send({ type: 'image.result', requestId, result });
      },
    });
    const { workdir } = await startRuntime(plane);
    const failed = async (turnId: string) => {
      plane.startTurn(turnId, 'look', { images: [image('a.png', 25)] });
      return events(await plane.turnEnd(turnId));
    };
    const error = (text: string) => [{ type: 'turn.failed', error: text }];
    expect(await failed(T1)).toEqual(error('an image of the message is missing: the image is gone'));
    expect(await failed(T2)).toEqual(error('an image of the message arrived damaged'));
    expect(await leftIn(workdir)).toEqual([]);
  });

  it('do not hold up an interrupt', async () => {
    const plane = await startPlane();
    await startRuntime(plane);
    plane.startTurn(T1, 'look', { images: [image('a.png', 25)] });
    await plane.waitFor(
      () => plane.received.some(({ frame }) => frame.type === 'image.request'),
      'a request',
    );
    plane.send({ type: 'turn.interrupt', turnId: T1 });
    expect(events(await plane.turnEnd(T1))).toEqual([{ type: 'turn.failed', error: 'interrupted' }]);
  });
});

describe('shutdown', () => {
  it('ends the active turn, delivers its last event and stops', async () => {
    const plane = await startPlane();
    const { runtime } = await startRuntime(plane, { stopGraceMs: 5_000 });
    plane.startTurn(T1, '/slow 30');
    await plane.waitFor(() => plane.events(T1).length > 1, 'the turn to run');
    plane.send({ type: 'shutdown', reason: 'session ended' });
    await runtime.done;
    expect(plane.events(T1).at(-1)?.event).toEqual({ type: 'turn.failed', error: 'interrupted' });
    expect(plane.connections).toBe(1);
  });
});

describe('the workspace', () => {
  const leavesReport = scripted(async function* ({ workdir, env }) {
    await Promise.resolve();
    const outputs = env?.['YOKE_OUTPUTS'];
    if (outputs !== undefined) {
      await mkdir(outputs, { recursive: true });
      await writeFile(join(outputs, 'report.md'), '# Report');
    }
    yield { type: 'message.completed', text: outputs ? relative(workdir, outputs) : 'nowhere', final: true };
    yield { type: 'turn.completed', ok: true, denied: [] };
  });
  const reports = (plane: FakeControlPlane) =>
    plane.received.filter(({ frame }) => frame.type === 'workspace.report').length;

  it('hands over the outputs and a report before a turn is over', async () => {
    const kept: string[] = [];
    let ended = false;
    const plane = await startPlane({
      onEvent: ({ turnId, seq, event }, p) => {
        ended ||= event.type === 'turn.completed';
        p.ack(turnId, seq);
      },
      onArtifact: (frame, p) => {
        expect(ended).toBe(false);
        if (frame.type === 'artifact.part') {
          kept.push(Buffer.from(frame.data, 'base64').toString());
        } else kept.push(frame.path);
        const refused = { ok: false, problem: 'full', error: 'no room' } as const;
        const reply =
          frame.type === 'artifact.part' ? refused : ({ ok: true, next: 0, artifact: null } as const);
        p.send({ type: 'artifact.reply', requestId: frame.requestId, reply });
      },
    });
    await startRuntime(plane, leavesReport);
    plane.startTurn(T1, 'go', { workspace: { maxArtifactBytes: 1_000 } });
    expect(reply(await plane.turnEnd(T1))).toEqual(['outputs']);
    expect(kept).toEqual(['outputs/report.md', '# Report']);
    expect(reports(plane)).toBe(1);
  });

  it('tells the agent where its outputs go, once, and only when they are kept', async () => {
    const notes: (string | undefined)[] = [];
    const plane = await startPlane();
    const { workdir } = await startRuntime(
      plane,
      scripted(async function* ({ note }) {
        await Promise.resolve();
        notes.push(note);
        yield { type: 'turn.completed', ok: true, denied: [] };
      }),
    );
    const workspace = { maxArtifactBytes: 1_000 };
    plane.startTurn(T1, 'go', { workspace });
    await plane.turnEnd(T1);
    plane.startTurn(T2, 'go', { workspace, harnessSessionId: 'known' });
    await plane.turnEnd(T2);
    plane.startTurn(T3, 'go', { workspace: { maxArtifactBytes: null } });
    await plane.turnEnd(T3);
    expect(notes[0]).toContain(`go into ${join(workdir, 'outputs')};`);
    expect(notes.slice(1)).toEqual([undefined, undefined]);
  });

  it('sends nothing to a control plane that did not ask, and keeps nothing when told so', async () => {
    const plane = await startPlane();
    await startRuntime(plane, leavesReport);
    plane.startTurn(T1, 'go');
    expect(reply(await plane.turnEnd(T1))).toEqual(['nowhere']);
    expect(reports(plane)).toBe(0);
    plane.startTurn(T2, 'go', { workspace: { maxArtifactBytes: null } });
    await plane.turnEnd(T2);
    expect(plane.received.some(({ frame }) => frame.type === 'artifact.offer')).toBe(false);
  });

  it('answers questions while a turn runs', async () => {
    const plane = await startPlane();
    const { workdir } = await startRuntime(plane);
    await writeFile(join(workdir, 'notes.txt'), 'hello');
    plane.startTurn(T1, '/slow 30');
    await plane.waitFor(() => plane.events(T1).length > 0, 'the turn');
    const task = { kind: 'file', path: 'notes.txt', offset: 0, length: 100, commit: null } as const;
    plane.send({ type: 'workspace.request', requestId: T2, task, maxSeconds: 10 });
    const answers = () =>
      plane.received.flatMap(({ frame }) => (frame.type === 'workspace.result' ? [frame] : []));
    await plane.waitFor(() => answers().length > 0, 'an answer');
    const data = Buffer.from('hello').toString('base64');
    expect(answers()[0]).toMatchObject({ requestId: T2, outcome: { ok: true, answer: { bytes: 5, data } } });
    plane.send({ type: 'turn.interrupt', turnId: T1 });
    await plane.turnEnd(T1);
  });
});

describe('skills of a session', () => {
  const pack = (name: string, instructions: string) => {
    const files = [{ path: 'run.sh', executable: true, content: Buffer.from('echo').toString('base64') }];
    const content = Buffer.from(
      JSON.stringify({ name, description: 'Synthetic', whenToUse: '', instructions, files }),
    );
    const digest = createHash('sha256').update(content).digest('hex');
    return { skill: { id: crypto.randomUUID(), name, digest, bytes: content.length }, content };
  };
  const serve =
    (packages: { skill: TurnSkill; content: Buffer }[], asked: string[] = []) =>
    ({ requestId, skillVersionId, offset }: SkillRequestFrame, plane: FakeControlPlane) => {
      asked.push(
        `${packages.find(({ skill }) => skill.id === skillVersionId)?.skill.name ?? '?'}@${String(offset)}`,
      );
      const found = packages.find(({ skill }) => skill.id === skillVersionId);
      const data = found?.content.subarray(offset, offset + 100).toString('base64');
      const result = data === undefined ? { ok: false as const, error: 'gone' } : { ok: true as const, data };
      plane.send({ type: 'skill.result', requestId, result });
    };

  it('come and go between turns, and are fetched once', async () => {
    const [one, two] = [pack('one', 'Say one.'), pack('two', 'Say two.')];
    const asked: string[] = [];
    const plane = await startPlane({ onSkill: serve([one, two], asked) });
    const { workdir } = await startRuntime(plane);
    const say = async (turnId: string, input: string, skills?: TurnSkill[]) => {
      plane.startTurn(turnId, input, skills && { skills });
      return reply(await plane.turnEnd(turnId));
    };
    expect(await say(T1, '/skills\n/skill one', [one.skill, two.skill])).toEqual([
      'Skills: one, two',
      'Say one.',
    ]);
    const first = asked.length;
    expect(first).toBeGreaterThan(2);
    expect(await say(T2, '/skills\n/skill one', [two.skill])).toEqual(['Skills: two', 'No skill one']);
    // From a control plane of before there were skills.
    expect(await say(T3, '/skills')).toEqual(['Skills: none']);
    expect(asked).toHaveLength(first);
    expect(await readdir(join(workdir, '.yoke', 'skills'))).toEqual([]);
  });

  it('are left out when they were removed meanwhile or are damaged, and the agent knows', async () => {
    const [kept, gone] = [pack('kept', 'Say kept.'), pack('gone', 'Say gone.')];
    const plane = await startPlane({ onSkill: serve([kept]) });
    await startRuntime(plane);
    const reports = (turnId: string) =>
      plane
        .events(turnId)
        .flatMap(({ event }) => (event.type === 'packages.reported' ? [event.missing] : []));
    plane.startTurn(T1, '/skills', { skills: [kept.skill, gone.skill], unavailable: [] });
    expect(reply(await plane.turnEnd(T1))).toEqual(['Skills: kept']);
    const removed = 'it was removed before the turn could get it';
    expect(reports(T1)).toEqual([[{ kind: 'skill', name: 'gone', reason: removed }]]);

    const other = { ...kept.skill, digest: gone.skill.digest };
    plane.startTurn(T2, 'hello\n/skills\n/note', { skills: [other], unavailable: [] });
    const [, skills, note] = reply(await plane.turnEnd(T2));
    expect(skills).toBe('Skills: none');
    expect(note).toContain('without the skill "kept": it arrived damaged.');
    expect(reports(T2)).toEqual([[{ kind: 'skill', name: 'kept', reason: 'it arrived damaged' }]]);

    // That all are there is only said to who asks.
    plane.startTurn(T3, 'hello', { skills: [kept.skill], unavailable: [], reportPackages: true });
    await plane.turnEnd(T3);
    expect(reports(T3)).toEqual([[]]);
  });

  it('are not reported to a control plane that does not know of it', async () => {
    const plane = await startPlane({ onSkill: serve([]) });
    await startRuntime(plane);
    plane.startTurn(T1, 'hello\n/note', { skills: [pack('gone', 'x').skill] });
    const end = await plane.turnEnd(T1);
    expect(reply(end)[1]).toContain('without the skill "gone"');
    expect(events(end).some(({ type }) => type === 'packages.reported')).toBe(false);
  });

  it('do not hold up an interrupt', async () => {
    const plane = await startPlane();
    await startRuntime(plane);
    plane.startTurn(T1, 'look', { skills: [pack('one', 'x').skill] });
    await plane.waitFor(
      () => plane.received.some(({ frame }) => frame.type === 'skill.request'),
      'a request',
    );
    plane.send({ type: 'turn.interrupt', turnId: T1 });
    expect(events(await plane.turnEnd(T1))).toEqual([{ type: 'turn.failed', error: 'interrupted' }]);
  });
});

describe('plugins of a session', () => {
  const hook = (event: string, command: string) => ({
    ...{ event, matcher: '', command, args: null, async: false, timeoutSeconds: 10 },
  });
  const content = Buffer.from(
    JSON.stringify({
      ...{ name: 'demo', agents: [], servers: [] },
      skills: [
        { name: 'tidy', description: 'Synthetic', instructions: 'Tidy up.', directory: 'skills/tidy' },
      ],
      commands: [
        { name: 'both', description: '', argumentHint: '', instructions: '/context\n/skill demo:$ARGUMENTS' },
      ],
      hooks: [hook('SessionStart', 'cat "$CLAUDE_PLUGIN_ROOT/start.txt"')],
      files: [
        { path: 'start.txt', executable: false, content: Buffer.from('Be tidy.').toString('base64') },
        { path: 'skills/tidy/SKILL.md', executable: false, content: '' },
      ],
    }),
  );
  const digest = createHash('sha256').update(content).digest('hex');
  const plugin: TurnPlugin = {
    ...{ id: crypto.randomUUID(), name: 'demo', digest, bytes: content.length },
    ...{ hooks: true, servers: true },
  };
  const serve = ({ requestId, offset }: PluginRequestFrame, plane: FakeControlPlane) => {
    const data = content.subarray(offset, offset + 300).toString('base64');
    plane.send({ type: 'plugin.result', requestId, result: { ok: true, data } });
  };

  it('bring commands, skills and hooks to the turns that have them', async () => {
    const plane = await startPlane({ onPlugin: serve });
    const { workdir } = await startRuntime(plane);
    const run = async (turnId: string, input: string, plugins: TurnPlugin[]) => {
      plane.startTurn(turnId, input, { plugins });
      return events(await plane.turnEnd(turnId));
    };
    const first = await run(T1, '/demo:both tidy', [plugin]);
    expect(first).toContainEqual({ type: 'command.used', command: 'demo:both' });
    expect(first.find(({ type }) => type === 'hook.ran')).toMatchObject({
      ...{ plugin: 'demo', event: 'SessionStart', ok: true, output: 'Be tidy.' },
    });
    const said = first.flatMap((event) => (event.type === 'message.completed' ? [event.text] : []));
    expect(said).toEqual(['From the plugin demo (SessionStart):\nBe tidy.', 'Tidy up.']);
    // Without its hooks, because of a setting.
    const quiet = await run(T2, '/skills', [{ ...plugin, hooks: false }]);
    expect(quiet.some(({ type }) => type === 'hook.ran')).toBe(false);
    expect(JSON.stringify(quiet)).toContain('Skills: demo.tidy');
    expect(JSON.stringify(await run(T3, '/skills\n/demo:both tidy', []))).toContain('Skills: none');
    expect(await readdir(join(workdir, '.yoke', 'plugins'))).toEqual([]);
  });
});
