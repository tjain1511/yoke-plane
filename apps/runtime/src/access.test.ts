import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AccessOpen } from '@yoke/contracts';
import { getHarnessAdapter } from '@yoke/harness-adapters';
import { FakeControlPlane } from '@yoke/testing/control-plane';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { detectAccess, HIGH_WATER } from './access.ts';
import type { Desktop } from './desktop/desktop.ts';
import { createLogger } from './logger.ts';
import { Redactor } from './redactor.ts';
import { Runtime } from './runtime.ts';

const GRANT = '0193f3a0-0000-7000-8000-0000000000aa';
const TURN = '0193f3a0-0000-7000-8000-0000000000bb';
const TOKEN = 'synthetic-access-token-0001';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The api's end of an access socket. */
class Side {
  text = '';
  readonly frames: unknown[] = [];
  closed = false;
  readonly socket: WebSocket;
  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on('message', (data: Buffer, isBinary) => {
      if (isBinary) this.text += data.toString();
      else this.frames.push(JSON.parse(data.toString()));
    });
    socket.on('close', () => {
      this.closed = true;
    });
  }
  type(text: string): void {
    this.socket.send(Buffer.from(text), { binary: true });
  }
}

async function until(check: () => boolean, what: string, limitMs = 5_000): Promise<void> {
  const deadline = performance.now() + limitMs;
  while (!check()) {
    if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

async function setUp(desktop?: Desktop) {
  const plane = await FakeControlPlane.start();
  cleanups.push(() => plane.close());
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  cleanups.push(
    () =>
      new Promise((resolve) => {
        for (const client of server.clients) client.terminate();
        server.close(resolve);
      }),
  );
  const arrivals: { side: Side; path: string | undefined; authorization: string | undefined }[] = [];
  server.on('connection', (socket, request) => {
    arrivals.push({
      side: new Side(socket),
      path: request.url,
      authorization: request.headers.authorization,
    });
  });
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  const workdir = await realpath(await mkdtemp(join(tmpdir(), 'yoke-access-')));
  const redactor = new Redactor();
  const logs: string[] = [];
  const log = createLogger('trace', redactor, (line) => logs.push(line));
  const runtime = new Runtime({
    controlPlaneUrl: plane.url,
    token: 'synthetic-runtime-token-0001',
    runtimeVersion: 'test',
    workdir,
    harnesses: ['fake'],
    access: await detectAccess(workdir, log),
    ...(desktop && { desktop, portPollMs: 50 }),
    getAdapter: getHarnessAdapter,
    redactor,
    log,
    heartbeatIntervalMs: 30,
    stopGraceMs: 200,
  });
  runtime.start();
  cleanups.push(async () => {
    await runtime.stop('test over');
    await rm(workdir, { recursive: true, force: true });
  });
  await plane.waitForConnection();

  const open = async (request: Partial<AccessOpen> = {}): Promise<Side> => {
    const before = arrivals.length;
    plane.send({
      type: 'access.open',
      grantId: GRANT,
      kind: 'terminal',
      port: null,
      url,
      token: TOKEN,
      maxSeconds: 60,
      ...request,
    });
    await until(() => arrivals.length > before, 'the socket of the machine');
    const side = arrivals[before]?.side;
    if (!side) throw new Error('unreachable');
    await until(() => side.frames.length > 0, 'the first frame');
    return side;
  };
  return { plane, runtime, workdir, logs, arrivals, open };
}

/** Processes, zombies aside, of the session that a shell leads. */
const alive = (sessionId: number): string[] =>
  readdirSync('/proc').filter((name) => {
    if (!/^\d+$/.test(name)) return false;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const [state, , , session] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return Number(session) === sessionId && state !== 'Z';
    } catch {
      return false;
    }
  });

async function shellId(side: Side): Promise<number> {
  side.type('echo "shell=$$."\r');
  await until(() => /shell=\d+\./.test(side.text), 'the ID of the shell');
  return Number(/shell=(\d+)\./.exec(side.text)?.[1]);
}

describe('a terminal', () => {
  it('is a login shell in the workspace that runs commands and follows the size of the window', async () => {
    const { plane, open, workdir, arrivals } = await setUp();
    expect(plane.received[0]?.frame).toMatchObject({ type: 'hello', access: ['terminal', 'port', 'exec'] });
    const side = await open();
    expect(arrivals[0]).toMatchObject({
      path: `/runtime/v1/access/${GRANT}`,
      authorization: `Bearer ${TOKEN}`,
    });
    expect(side.frames).toEqual([{ type: 'opened', measures: true }]);

    side.type('echo "$((40 + 2)) in $PWD"; tty\r');
    await until(() => side.text.includes(`42 in ${workdir}`) && side.text.includes('/dev/pts/'), 'output');
    side.type('stty size\r');
    await until(() => side.text.includes('24 80\r'), 'the first size');
    side.socket.send(JSON.stringify({ type: 'resize', cols: 131, rows: 43 }));
    await until(() => {
      side.type('stty size\r');
      return side.text.includes('43 131\r');
    }, 'the new size');

    // Ctrl-C reaches the program, not the runtime.
    const session = await shellId(side);
    side.type('sleep 60\r');
    await until(() => alive(session).length === 2, 'the program');
    side.type('\x03');
    side.type('echo "still $((1 + 1))"\r');
    await until(() => side.text.includes('still 2'), 'the shell after an interrupt');
    side.type('exit\r');
    await until(() => side.closed, 'the end of the shell');
  });

  it('loses no key when the window changes while the shell asks for the cursor', async () => {
    const { open } = await setUp();
    const side = await open();
    // Bash does not ask.
    await until(() => side.text.includes('$ ') || side.text.includes('\x1b[6n'), 'the prompt');
    side.socket.send(JSON.stringify({ type: 'resize', cols: 101, rows: 20 }));
    await sleep(10);
    side.type('\x1b[1;5R');
    for (const key of 'echo "every-$((40 + 2))"\r') {
      side.type(key);
      await sleep(1);
    }
    await until(() => side.text.includes('every-42'), 'the whole command');
  });

  it('knows no credentials, not even while a turn has some', async () => {
    const leaked = { YOKE_RUNTIME_TOKEN: 'leak-runtime-1', CLAUDE_CODE_OAUTH_TOKEN: 'leak-login-1' };
    Object.assign(process.env, leaked);
    cleanups.push(() => {
      for (const name of Object.keys(leaked)) Reflect.deleteProperty(process.env, name);
      return Promise.resolve();
    });
    const { plane, open } = await setUp();
    plane.startTurn(TURN, '/sleep 1000', {
      secretEnv: { BOUND_SECRET: 'leak-bound-1' },
      gatewayUrl: 'http://gateway.test/mcp?token=leak-gateway-1',
    });
    const side = await open();
    side.type('env; echo "do""ne"\r');
    await until(() => side.text.includes('done'), 'the environment');
    expect(side.text).toContain('TERM=xterm-256color');
    expect(side.text).not.toMatch(/leak-|YOKE_|TOKEN|SECRET/);
  });

  it('finds the programs of the runtime, which the profile of the image does not know', async () => {
    const tools = await mkdtemp(join(tmpdir(), "it's tools-"));
    await writeFile(join(tools, 'yoke-tool'), '#!/bin/sh\necho "tool-$((40 + 2))"\n', { mode: 0o755 });
    const before = process.env['PATH'];
    process.env['PATH'] = `${tools}:${before ?? ''}`;
    cleanups.push(async () => {
      process.env['PATH'] = before;
      await rm(tools, { recursive: true });
    });
    const { open } = await setUp();
    const side = await open();
    side.type('yoke-tool; echo "path=$PATH."; echo "left=$add$dir."\r');
    await until(() => /left=[^$"]*\.\r/.test(side.text), 'the end of the commands');
    expect(side.text).toContain('tool-42');
    const path = /path=([^$"]*?)\.\r/.exec(side.text)?.[1]?.split(':') ?? [];
    expect(path[0]).toBe(tools);
    expect(new Set(path).size).toBe(path.length);
    // What the profile chose keeps its order behind it.
    expect(path).toContain('/usr/bin');
    expect(side.text).toContain('left=.');
  });

  it('takes everything it started with it when the control plane cuts it', async () => {
    const { open, logs } = await setUp();
    const side = await open();
    const session = await shellId(side);
    // One ignores the hang-up, one is stopped, one is in the foreground.
    side.type('sh -c \'trap "" HUP TERM; echo "stub""born"; while :; do sleep 1; done\' &\r');
    side.type('sleep 61 & kill -STOP $!\r');
    await until(() => side.text.includes('stubborn'), 'the background process');
    side.type('sleep 62\r');
    await until(() => alive(session).length >= 4, 'the processes');
    side.socket.terminate();
    const cutAt = performance.now();
    await until(() => alive(session).length === 0, 'the processes to be gone');
    expect(performance.now() - cutAt).toBeLessThan(1_500);
    expect(logs.join('\n')).not.toMatch(/stubborn|sleep 6|synthetic-access-token/);
  });

  it('ends with the runtime, and by itself when its time is over', async () => {
    const { open, runtime } = await setUp();
    const short = await open({ maxSeconds: 1 });
    const first = await shellId(short);
    await until(() => short.closed && alive(first).length === 0, 'the end of its time');
    const side = await open({ grantId: TURN });
    const session = await shellId(side);
    await runtime.stop('test');
    expect(alive(session)).toEqual([]);
  });

  it('does not run ahead of a reader that is slow', async () => {
    const { open } = await setUp();
    const side = await open();
    let bytes = 0;
    side.socket.on('message', (data: Buffer) => (bytes += data.length));
    // What the runtime holds: all that it sent and the network has not taken. The memory of this process
    // would say nothing, because the reader, its text and what was not collected yet are in it too.
    let held = 0;
    let largest = 0;
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const { send } = WebSocket.prototype;
    vi.spyOn(WebSocket.prototype, 'send').mockImplementation(function (this: WebSocket, ...args: unknown[]) {
      Reflect.apply(send, this, args);
      if (this === side.socket || !Buffer.isBuffer(args[0])) return;
      largest = Math.max(largest, args[0].length);
      held = Math.max(held, this.bufferedAmount);
    });
    cleanups.push(() => Promise.resolve(vi.restoreAllMocks()));
    side.type('head -c 30000000 /dev/zero | tr "\\0" "x"; echo; echo "fin""ished"\r');
    await until(() => bytes > 100_000, 'output');
    side.socket.pause();
    await until(() => held > HIGH_WATER, 'a reader that is behind');
    await sleep(500);
    side.socket.resume();
    // 30 MB through a pseudo-terminal takes seconds when the other tests keep the processors busy.
    await until(() => side.text.includes('finished'), 'the rest', 25_000);
    expect(bytes).toBeGreaterThan(30_000_000);
    // It stops with the chunk that goes beyond the mark. A frame has a header of up to 14 bytes.
    expect(held).toBeLessThanOrEqual(HIGH_WATER + largest + 14);
    // One read of a pipe.
    expect(largest).toBeLessThanOrEqual(65_536);
  }, 30_000);
});

describe('a window', () => {
  it('stops the shell until somebody drew what it said, and lets Ctrl+C through', async () => {
    const { open } = await setUp();
    const WINDOW = 200_000;
    const side = await open({ window: WINDOW });
    expect(side.frames).toEqual([{ type: 'opened', measures: true, flow: true }]);
    let bytes = 0;
    side.socket.on('message', (data: Buffer, isBinary) => {
      if (isBinary) bytes += data.length;
    });
    const drawn = (count: number) => {
      side.socket.send(JSON.stringify({ type: 'ack', bytes: count }));
    };
    side.type("tr '\\0' x </dev/zero\r");
    await until(() => bytes >= WINDOW, 'a full window');
    await sleep(200);
    const full = bytes;
    // One read of the pipe may go beyond it.
    expect(full).toBeLessThan(WINDOW + 70_000);
    drawn(full);
    await until(() => bytes >= full + WINDOW, 'the next one');
    side.type("\x03echo again''there\r");
    // The rest of the window is all that still comes.
    const more = setInterval(() => {
      drawn(bytes);
    }, 5);
    await until(() => side.text.includes('againthere'), 'the shell after an interrupt');
    clearInterval(more);
    expect(bytes).toBeLessThan(full + 4 * WINDOW);
  });

  it('is not kept for a control plane that never says what was drawn', async () => {
    const { open } = await setUp();
    const side = await open();
    expect(side.frames).toEqual([{ type: 'opened', measures: true }]);
    side.type("head -c 3000000 /dev/zero | tr '\\0' x; echo fin''ished\r");
    await until(() => side.text.includes('finished'), 'all of it', 10_000);
  });
});

describe('a port', () => {
  it('joins one connection to the loopback address of the machine', async () => {
    const { open } = await setUp();
    const echo = createServer((socket) => socket.on('error', () => undefined).pipe(socket));
    echo.listen(0, '127.0.0.1');
    await once(echo, 'listening');
    cleanups.push(() => new Promise((resolve) => echo.close(resolve)));
    const { port } = echo.address() as AddressInfo;
    const side = await open({ kind: 'port', port });
    expect(side.frames).toEqual([{ type: 'opened', measures: true }]);
    side.type('over the relay');
    await until(() => side.text === 'over the relay', 'the echo');
    side.socket.close();
  });

  it('never leads to the browser that the agent controls, nor is one of them reported', async () => {
    const [firefox, controller, app] = [18_481, 18_482, 18_483];
    const serve = async (port: number, argv0: string) => {
      const script = `require('node:net').createServer((s) => s.end('reached')).listen(${String(port)}, '127.0.0.1', () => console.log('up'))`;
      const child = spawn(process.execPath, ['-e', script], { argv0, stdio: ['ignore', 'pipe', 'inherit'] });
      cleanups.push(async () => {
        if (child.signalCode !== null) return;
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      });
      await once(child.stdout, 'data');
      return child;
    };
    await serve(firefox, 'firefox');
    await serve(controller, '/opt/yoke/desktop/agent-browser');
    const program = await serve(app, 'app');
    const desktop: Partial<Desktop> = {
      browserState: undefined,
      onBrowserChange: () => undefined,
      letAgentBrowse: () => undefined,
      turnEnded: () => undefined,
      shellEnv: {},
      offersBrowser: true,
      browserPort: firefox,
      close: () => Promise.resolve(),
    };
    const { plane, open } = await setUp(desktop as Desktop);
    for (const port of [firefox, controller]) {
      const side = await open({ kind: 'port', port });
      expect(side.frames).toEqual([{ type: 'failed' }]);
      await until(() => side.closed, 'the end');
      expect(side.text).toBe('');
    }
    const side = await open({ kind: 'port', port: app });
    await until(() => side.text === 'reached', 'the program of the person');
    const reported = () =>
      plane.received.flatMap(({ frame }) =>
        frame.type === 'machine.report' ? frame.listening.map(({ port }) => port) : [],
      );
    await until(() => reported().includes(app), 'the report');
    expect(reported()).not.toContain(firefox);
    expect(reported()).not.toContain(controller);

    program.kill();
    const last = () =>
      plane.received
        .flatMap(({ frame }) => (frame.type === 'machine.report' ? [frame.listening] : []))
        .at(-1);
    await until(() => last()?.length === 0, 'the report that it is gone', 15_000);
  });

  it('says so when nothing listens', async () => {
    const { open } = await setUp();
    const side = await open({ kind: 'port', port: 1 });
    expect(side.frames).toEqual([{ type: 'failed' }]);
    await until(() => side.closed, 'the end');
  });

  it('reports a socket that it could not open', async () => {
    const { plane } = await setUp();
    // The fake control plane knows no such path, like an api instance that does not wait for it.
    plane.send({
      type: 'access.open',
      grantId: GRANT,
      kind: 'terminal',
      port: null,
      url: null,
      token: TOKEN,
      maxSeconds: 60,
    });
    await until(
      () => plane.received.some(({ frame }) => frame.type === 'access.failed' && frame.grantId === GRANT),
      'the report',
    );
  });
});
