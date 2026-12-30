import { once } from 'node:events';
import { connect } from 'node:net';
import type { Readable, Writable } from 'node:stream';
import {
  AccessMachineCommand,
  type AccessMachineFrame,
  type DesktopProblem,
  type DesktopStep,
  type MachineAccessKind,
  type AccessOpen,
  MAX_ACCESS_FRAME_BYTES,
} from '@yoke/contracts';
import type { Logger } from 'pino';
import { WebSocket } from 'ws';
import { runtimeUrl } from './connection.ts';
import { type Desktop, DesktopError } from './desktop/desktop.ts';
import { openTerminal, terminalsWork } from './terminal.ts';

export interface TunnelOptions {
  controlPlaneUrl: string;
  /** Where terminals open. */
  workdir: () => string;
  /** Missing: this machine has none. */
  desktop?: Desktop | undefined;
  log: Logger;
  /** The socket for a grant could not be opened. */
  onFailed: (grantId: string) => void;
}

/** What the bytes of a grant go to and come from. */
interface Target {
  input: Writable;
  output: Readable;
  resize?: (cols: number, rows: number) => void;
  close: () => Promise<void>;
}

const HANDSHAKE_LIMIT_MS = 10_000;
const CONNECT_LIMIT_MS = 5_000;
/** Bytes that wait for the network before the target is no longer read, and is read again. */
const HIGH_WATER = 512 * 1024;
const LOW_WATER = 128 * 1024;
/** The control plane probes every ten seconds. Without it nobody could cut the access. */
const SILENCE_LIMIT_MS = 60_000;

/** What this machine can offer. A terminal needs programs that an image may lack. */
export async function detectAccess(
  workdir: string,
  log: Logger,
  desktop?: Desktop,
): Promise<MachineAccessKind[]> {
  const others: MachineAccessKind[] = desktop?.isOffered ? ['port', 'desktop'] : ['port'];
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
      // A desktop can take minutes, and has to answer the probes meanwhile. Nothing for it comes before
      // `opened`.
      if (request.kind !== 'desktop') socket.pause();
      target = await this.#target(request, (step) => {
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
      say(socket, { type: 'opened', ...(window !== undefined && { flow: true }) });
      join(socket, target, window, log);
      await closed;
    } finally {
      clearTimeout(lifetime);
      guard.stop();
      await target?.close();
      log.info('access ended');
    }
  }

  #target(request: AccessOpen, onStep: (step: DesktopStep) => void): Promise<Target> {
    const { kind, port } = request;
    const { workdir, desktop } = this.#options;
    if (kind === 'terminal') return openTerminal(workdir(), undefined, desktop?.env);
    if (kind === 'desktop') return openDesktop(desktop, request, onStep);
    if (port === null) throw new Error('a port grant has no port');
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
  return {
    input,
    output,
    close: () => {
      output.destroy();
      return Promise.resolve();
    },
  };
}

/** Only ever this machine's own loopback address, whatever the request says. */
async function openPort(port: number): Promise<Target> {
  const socket = connect({ host: '127.0.0.1', port });
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(CONNECT_LIMIT_MS) });
  } catch (error) {
    socket.destroy();
    throw error;
  }
  socket.setNoDelay(true);
  return {
    input: socket,
    output: socket,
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
  const { input, output, resize } = target;
  let sent = 0;
  let drawn = 0;
  const isOpen = () => window === undefined || sent - drawn < window;
  const goOn = () => {
    if (output.isPaused() && socket.bufferedAmount <= LOW_WATER && isOpen()) output.resume();
  };
  output.on('data', (chunk: Buffer) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    sent += chunk.length;
    socket.send(chunk, { binary: true }, goOn);
    if (socket.bufferedAmount > HIGH_WATER || !isOpen()) output.pause();
  });
  const over = () => {
    socket.close(1000);
  };
  output.on('error', over);
  output.on('end', over);
  output.on('close', over);
  input.on('drain', () => {
    socket.resume();
  });
  socket.on('message', (data: Buffer, isBinary) => {
    if (isBinary) {
      if (!input.write(data)) socket.pause();
      return;
    }
    const command = parseCommand(data);
    if (command?.type === 'resize') resize?.(command.cols, command.rows);
    else if (command?.type === 'ack') {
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
