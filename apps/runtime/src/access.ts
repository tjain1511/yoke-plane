import { once } from 'node:events';
import { connect } from 'node:net';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  AccessMachineCommand,
  type AccessMachineFrame,
  type DesktopProblem,
  type DesktopStep,
  type MachineAccessKind,
  type AccessOpen,
  MAX_ACCESS_FRAME_BYTES,
  PROCESS_STREAM,
  type ProcessStart,
} from '@yoke/contracts';
import { Samples } from '@yoke/domain';
import type { Logger } from 'pino';
import { WebSocket } from 'ws';
import { runtimeUrl } from './connection.ts';
import { type Desktop, DesktopError } from './desktop/desktop.ts';
import { isBrowserControllerPort } from './listening-ports.ts';
import { openProcess, type ProcessEnd } from './process.ts';
import { openTerminal, terminalsWork } from './terminal.ts';

export interface TunnelOptions {
  controlPlaneUrl: string;
  /** Where terminals open. */
  workdir: () => string;
  /** Variables for the shells of people, next to those of the desktop. */
  shellEnv?: Readonly<Record<string, string>>;
  /** The values of the session, which may be on their way. */
  environment?: () => Promise<Readonly<Record<string, string>>>;
  /** Missing: this machine has none. */
  desktop?: Desktop | undefined;
  log: Logger;
  /** The socket for a grant could not be opened. */
  onFailed: (grantId: string) => void;
}

/** What the bytes of a grant go to and come from. */
interface Target {
  input: Writable;
  outputs: {
    stream: Readable;
    /** The first byte of its frames, when there is more than one. */ tag?: number;
  }[];
  resize?: (cols: number, rows: number) => void;
  /** No more input, of a process that may still have something to say. */
  eof?: () => void;
  /** Takes the browser of a desktop from the agent, or gives it back. */
  hold?: (held: boolean) => void;
  /** How long it takes to answer, where that can be asked. Otherwise the echo of what is typed tells. */
  answerMs?: () => Promise<number | null>;
  /** Of a process. */
  ended?: Promise<ProcessEnd>;
  close: () => Promise<void>;
}

const HANDSHAKE_LIMIT_MS = 10_000;
const CONNECT_LIMIT_MS = 5_000;
const START_LIMIT_MS = 10_000;
/** What a process left behind may hold its output open. After it ended, this much silence is the end. */
const LAST_WORDS_MS = 1_000;
/** Output that comes later than this after a key was hardly its echo. */
const ECHO_LIMIT_MS = 1_000;
/** Bytes that wait for the network before the target is no longer read, and is read again. */
export const HIGH_WATER = 512 * 1024;
const LOW_WATER = 128 * 1024;
/** The control plane probes every ten seconds. Without it nobody could cut the access. */
const SILENCE_LIMIT_MS = 60_000;

/** What this machine can offer. A terminal needs programs that an image may lack. */
export async function detectAccess(
  workdir: string,
  log: Logger,
  desktop?: Desktop,
): Promise<MachineAccessKind[]> {
  const others: MachineAccessKind[] = desktop?.isOffered ? ['port', 'exec', 'desktop'] : ['port', 'exec'];
  if (await terminalsWork(workdir)) return ['terminal', ...others];
  log.warn('this machine cannot offer a terminal: `script` or `stty` is missing or does not work');
  return others;
}

/** The sockets that carry the bytes of access grants, each dialled when the control plane asks for it. */
export class AccessTunnels {
  readonly #options: TunnelOptions;
  readonly #open = new Map<string, { end: () => void; ended: Promise<void> }>();

  constructor(options: TunnelOptions) {
    this.#options = options;
  }

  open(request: AccessOpen): void {
    const { grantId, kind, port } = request;
    if (this.#open.has(grantId)) return;
    const log = this.#options.log.child({ grantId, kind, port });
    const stop = new AbortController();
    const ended = this.#run(request, stop, log)
      .catch((error: unknown) => {
        log.error({ err: error }, 'access failed');
      })
      .finally(() => {
        this.#open.delete(grantId);
      });
    this.#open.set(grantId, {
      end: () => {
        stop.abort();
      },
      ended,
    });
  }

  /** Ends all of them, and what runs in their terminals. */
  async close(): Promise<void> {
    const open = [...this.#open.values()];
    for (const { end } of open) end();
    await Promise.all(open.map(({ ended }) => ended));
  }

  async #run(request: AccessOpen, stop: AbortController, log: Logger): Promise<void> {
    const { controlPlaneUrl, onFailed } = this.#options;
    const socket = new WebSocket(runtimeUrl(request.url ?? controlPlaneUrl, `access/${request.grantId}`), {
      headers: { authorization: `Bearer ${request.token}` },
      handshakeTimeout: HANDSHAKE_LIMIT_MS,
      maxPayload: MAX_ACCESS_FRAME_BYTES,
      perMessageDeflate: false,
    });
    // Listens before the socket opens, because it may arrive together with the handshake.
    const started = request.kind === 'exec' ? startOf(socket) : undefined;
    // Its message may name the address, never the token, which is in a header.
    socket.on('error', (error) => {
      log.warn({ err: error }, 'access connection error');
    });
    const closed = new Promise<void>((resolve) => {
      socket.once('close', () => {
        resolve();
      });
    });
    const abandon = () => {
      socket.terminate();
    };
    stop.signal.addEventListener('abort', abandon);
    const opened = await Promise.race([
      once(socket, 'open').then(() => true),
      closed.then(() => false),
    ]).catch(() => false);
    if (!opened) {
      if (!stop.signal.aborted) onFailed(request.grantId);
      return;
    }

    // Listens at once: the socket may close or be probed while the target is still being opened.
    const guard = watchdog(socket);
    const lifetime = setTimeout(abandon, request.maxSeconds * 1000);
    let target: Target | undefined;
    let problem: DesktopProblem | undefined;
    try {
      const start = await started;
      // A desktop can take minutes, and has to answer the probes meanwhile. Nothing for it comes before
      // `opened`.
      if (request.kind !== 'desktop') socket.pause();
      target = await this.#target(request, start, (step) => {
        if (socket.readyState === WebSocket.OPEN) say(socket, { type: 'preparing', step });
      }).catch((error: unknown) => {
        log.warn({ err: error }, 'could not open the target of an access grant');
        if (error instanceof DesktopError) problem = error.problem;
        return undefined;
      });
      socket.resume();
      if (!target) {
        if (socket.readyState === WebSocket.OPEN)
          say(socket, { type: 'failed', ...(problem && { problem }) });
        socket.close(1000);
        await closed;
        return;
      }
      if (socket.readyState !== WebSocket.OPEN) return;
      log.info('access opened');
      const window = request.kind === 'port' ? undefined : request.window;
      say(socket, { type: 'opened', measures: true, ...(window !== undefined && { flow: true }) });
      join(socket, target, window, log);
      await closed;
    } finally {
      clearTimeout(lifetime);
      guard.stop();
      await target?.close();
      log.info('access ended');
    }
  }

  async #target(
    request: AccessOpen,
    start: ProcessStart | undefined,
    onStep: (step: DesktopStep) => void,
  ): Promise<Target> {
    const { kind, port } = request;
    const { workdir, desktop } = this.#options;
    const isShell = kind === 'terminal' || kind === 'exec';
    const values = isShell ? await this.#options.environment?.() : undefined;
    const extraEnv = { ...values, ...this.#options.shellEnv, ...desktop?.shellEnv };
    if (kind === 'terminal') {
      const { output, input, resize, close } = await openTerminal(workdir(), undefined, { extraEnv });
      return { input, outputs: [{ stream: output }], resize, close };
    }
    if (kind === 'desktop') return openDesktop(desktop, request, onStep);
    if (kind === 'exec') {
      if (!start) throw new Error('nobody said what to run');
      const { stdout, stderr, ...process } = await openProcess(start, workdir(), extraEnv);
      return {
        ...process,
        outputs: [
          { stream: stdout, tag: PROCESS_STREAM.stdout },
          ...(stderr ? [{ stream: stderr, tag: PROCESS_STREAM.stderr }] : []),
        ],
      };
    }
    if (port === null) throw new Error('a port grant has no port');
    if (port === desktop?.browserPort || (desktop?.offersBrowser && isBrowserControllerPort(port))) {
      throw new Error('private desktop browser port');
    }
    return openPort(port);
  }
}

async function openDesktop(
  desktop: Desktop | undefined,
  { desktop: rights = { viewOnly: true, clipboard: false } }: AccessOpen,
  onStep: (step: DesktopStep) => void,
): Promise<Target> {
  if (!desktop?.isOffered) throw new DesktopError('unsupported_system', 'this machine has no desktop');
  const { input, output } = await desktop.connect(rights, onStep);
  // The machine holds to it, whatever the browser sends.
  const holder = rights.viewOnly ? undefined : desktop.holdBrowser();
  return {
    input,
    outputs: [{ stream: output }],
    ...(holder && { hold: holder.hold }),
    answerMs: () => desktop.answerMs(),
    close: () => {
      holder?.end();
      output.destroy();
      return Promise.resolve();
    },
  };
}

/** What to run. Undefined when nobody says so in time. */
const startOf = (socket: WebSocket): Promise<ProcessStart | undefined> =>
  new Promise((resolve) => {
    const limit = setTimeout(() => {
      resolve(undefined);
    }, HANDSHAKE_LIMIT_MS + START_LIMIT_MS);
    const done = (start?: ProcessStart) => {
      clearTimeout(limit);
      resolve(start);
    };
    socket.once('message', (data: Buffer, isBinary) => {
      const command = isBinary ? undefined : parseCommand(data);
      done(command?.type === 'start' ? command : undefined);
    });
    socket.once('close', () => {
      done();
    });
  });

/**
 * Only ever this machine's own loopback addresses, whatever the request says. Some servers listen on the one
 * of IPv6 alone, because `localhost` led there.
 */
async function openPort(port: number): Promise<Target> {
  try {
    return await openPortAt('127.0.0.1', port);
  } catch (error) {
    return openPortAt('::1', port).catch(() => {
      throw error;
    });
  }
}

async function openPortAt(host: string, port: number): Promise<Target> {
  const socket = connect({ host, port });
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(CONNECT_LIMIT_MS) });
  } catch (error) {
    socket.destroy();
    throw error;
  }
  socket.setNoDelay(true);
  return {
    input: socket,
    outputs: [{ stream: socket }],
    close: () => {
      socket.destroy();
      return Promise.resolve();
    },
  };
}

const say = (socket: WebSocket, frame: AccessMachineFrame): void => {
  socket.send(JSON.stringify(frame));
};

/** Drops a socket that the control plane no longer probes. */
function watchdog(socket: WebSocket): { stop: () => void } {
  let heardAt = performance.now();
  const heard = () => {
    heardAt = performance.now();
  };
  socket.on('ping', heard);
  const timer = setInterval(() => {
    // While it is not read, nothing can be heard.
    if (socket.isPaused) heard();
    else if (performance.now() - heardAt > SILENCE_LIMIT_MS) socket.terminate();
  }, SILENCE_LIMIT_MS / 10);
  return {
    stop: () => {
      clearInterval(timer);
    },
  };
}

/**
 * Passes bytes both ways. Neither side is read faster than the other one takes them. With a `window`,
 * that is what the screen of a person takes, not only what the network does.
 */
function join(socket: WebSocket, target: Target, window: number | undefined, log: Logger): void {
  const { input, outputs, resize, eof, hold, answerMs, ended } = target;
  const [waited, echoes] = [new Samples(64), new Samples(16)];
  let typedAt: number | undefined;
  let sent = 0;
  let drawn = 0;
  let heardAt = performance.now();
  const isOpen = () => window === undefined || sent - drawn < window;
  const goOn = () => {
    if (socket.bufferedAmount > LOW_WATER || !isOpen()) return;
    for (const { stream } of outputs) if (stream.isPaused()) stream.resume();
  };
  const over = () => {
    socket.close(1000);
  };
  for (const { stream, tag } of outputs) {
    stream.on('data', (chunk: Buffer) => {
      const arrivedAt = (heardAt = performance.now());
      if (typedAt !== undefined) {
        if (arrivedAt - typedAt < ECHO_LIMIT_MS) echoes.add(arrivedAt - typedAt);
        typedAt = undefined;
      }
      if (socket.readyState !== WebSocket.OPEN) return;
      sent += chunk.length;
      socket.send(
        tag === undefined ? chunk : Buffer.concat([Buffer.of(tag), chunk]),
        { binary: true },
        () => {
          waited.add(performance.now() - arrivedAt);
          goOn();
        },
      );
      if (socket.bufferedAmount > HIGH_WATER || !isOpen()) for (const each of outputs) each.stream.pause();
    });
    if (ended) stream.on('error', () => undefined);
    else for (const event of ['error', 'end', 'close']) stream.on(event, over);
  }
  if (ended) {
    void ended.then(async (end) => {
      const isDone = () =>
        socket.readyState !== WebSocket.OPEN ||
        outputs.every(({ stream }) => stream.readableEnded || stream.destroyed);
      heardAt = performance.now();
      while (!isDone() && performance.now() - heardAt < LAST_WORDS_MS) {
        await sleep(10);
        // What waits for the network is not silence.
        if (outputs.some(({ stream }) => stream.isPaused())) heardAt = performance.now();
      }
      if (socket.readyState !== WebSocket.OPEN) return;
      say(socket, { type: 'exit', ...end });
      over();
    });
  }
  input.on('drain', () => {
    socket.resume();
  });
  // A socket that is paused forever would never close.
  input.on('close', () => {
    socket.resume();
  });
  socket.on('message', (data: Buffer, isBinary) => {
    if (isBinary) {
      typedAt ??= performance.now();
      if (input.writable && !input.write(data)) socket.pause();
      return;
    }
    const command = parseCommand(data);
    if (command?.type === 'resize') resize?.(command.cols, command.rows);
    else if (command?.type === 'eof') eof?.();
    else if (command?.type === 'hold') hold?.(command.held);
    else if (command?.type === 'measure') {
      void (answerMs?.() ?? Promise.resolve(echoes.at(0.5))).then((ms) => {
        if (socket.readyState !== WebSocket.OPEN) return;
        say(socket, { type: 'measured', runtimeMs: waited.at(0.5), answerMs: ms });
      });
    } else if (command?.type === 'ack') {
      drawn = Math.min(sent, Math.max(drawn, command.bytes));
      goOn();
    } else log.warn('ignored an unknown access command');
  });
}

function parseCommand(data: Buffer): AccessMachineCommand | undefined {
  try {
    return AccessMachineCommand.safeParse(JSON.parse(data.toString())).data;
  } catch {
    return undefined;
  }
}
