import {
  type MachineAccessKind,
  ControlFrame,
  type HarnessKind,
  RUNTIME_PROTOCOL_VERSION,
  WORKSPACE_VERSION,
  type RuntimeFrame,
} from '@yoke/contracts';
import type { Logger } from 'pino';
import { WebSocket, type RawData } from 'ws';

export interface ConnectionOptions {
  controlPlaneUrl: string;
  token: string;
  runtimeVersion: string;
  harnesses: HarnessKind[];
  access: MachineAccessKind[];
  log: Logger;
  /** Reconnect delays double from `minMs` to `maxMs`, with jitter. */
  backoff: { minMs: number; maxMs: number };
  onReady: (welcome: Extract<ControlFrame, { type: 'welcome' }>) => void;
  onFrame: (frame: Exclude<ControlFrame, { type: 'welcome' | 'rejected' }>) => void;
  /** The control plane refused this runtime for good; it must stop, not retry. */
  onRejected: (reason: string) => void;
}

const HANDSHAKE_LIMIT_MS = 10_000;
/** Heartbeat intervals without a pong before the connection counts as dead. */
const MAX_MISSED_PONGS = 3;

export function runtimeUrl(controlPlaneUrl: string, path: string): string {
  const url = new URL(controlPlaneUrl);
  url.protocol = url.protocol.replace(/^http/, 'ws');
  url.pathname = `${url.pathname.replace(/\/$/, '')}/runtime/v1/${path}`;
  return url.href;
}

/** Keeps one WebSocket to the control plane and replaces it whenever it drops. */
export class Connection {
  readonly #options: ConnectionOptions;
  #socket: WebSocket | undefined;
  #welcomed = false;
  #nextToken: string | undefined;
  #stopped = false;
  #attempt = 0;
  #missedPongs = 0;
  /** The connection was given up on purpose, so the next one does not wait. */
  #renewing = false;
  #retry: NodeJS.Timeout | undefined;

  constructor(options: ConnectionOptions) {
    this.#options = options;
  }

  /** The handshake is complete and frames can be sent. */
  get ready(): boolean {
    return this.#welcomed && this.#socket?.readyState === WebSocket.OPEN;
  }

  start(): void {
    const { log, controlPlaneUrl, runtimeVersion, harnesses, access } = this.#options;
    // Each welcome supplies the next token. Until one arrives, the last one still works.
    const token = this.#nextToken ?? this.#options.token;
    const socket = new WebSocket(runtimeUrl(controlPlaneUrl, 'connect'), {
      handshakeTimeout: HANDSHAKE_LIMIT_MS,
      perMessageDeflate: false,
    });
    this.#socket = socket;
    this.#welcomed = false;
    this.#missedPongs = 0;
    const noWelcome = setTimeout(() => {
      log.warn('the control plane did not answer the handshake');
      socket.terminate();
    }, HANDSHAKE_LIMIT_MS * 2);

    socket.on('open', () => {
      const hello: RuntimeFrame = {
        type: 'hello',
        protocol: RUNTIME_PROTOCOL_VERSION,
        token,
        runtimeVersion,
        harnesses,
        access,
        images: true,
        activities: true,
        messages: true,
        workspace: WORKSPACE_VERSION,
        skills: true,
        plugins: true,
        repositories: true,
        connectors: true,
        environment: true,
      };
      socket.send(JSON.stringify(hello));
    });
    socket.on('pong', () => {
      this.#missedPongs = 0;
    });
    socket.on('message', (data) => {
      const frame = this.#parse(data);
      if (!frame) return;
      if (frame.type === 'rejected') {
        clearTimeout(noWelcome);
        this.#stopped = true;
        log.error({ reason: frame.reason }, 'the control plane rejected this runtime');
        socket.close();
        this.#options.onRejected(frame.reason);
      } else if (frame.type === 'welcome') {
        clearTimeout(noWelcome);
        this.#nextToken = frame.resumeToken;
        this.#welcomed = true;
        this.#attempt = 0;
        log.info({ sessionId: frame.sessionId, generation: frame.generation }, 'connected');
        this.#options.onReady(frame);
      } else if (this.#welcomed) {
        this.#options.onFrame(frame);
      }
    });
    // `close` always follows, and handles the reconnect.
    socket.on('error', (error) => {
      log.warn({ err: error }, 'connection error');
    });
    socket.on('close', (code) => {
      clearTimeout(noWelcome);
      this.#welcomed = false;
      if (this.#stopped) return;
      if (this.#renewing) {
        this.#renewing = false;
        this.start();
        return;
      }
      const { minMs, maxMs } = this.#options.backoff;
      const delay = Math.min(maxMs, minMs * 2 ** Math.min(this.#attempt++, 20)) * (0.5 + Math.random() / 2);
      log.warn({ code, delayMs: Math.round(delay) }, 'disconnected, will reconnect');
      this.#retry = setTimeout(() => {
        this.start();
      }, delay);
    });
  }

  /** Resolves once the frame was handed to the network or the connection failed. */
  send(frame: string): Promise<void> {
    return new Promise((resolve) => {
      if (!this.ready || !this.#socket) {
        resolve();
        return;
      }
      this.#socket.send(frame, () => {
        resolve();
      });
    });
  }

  /** Detects a connection that died without a close. Call it on every heartbeat. */
  probe(): void {
    if (!this.ready) return;
    if (this.#missedPongs >= MAX_MISSED_PONGS) {
      this.#socket?.terminate();
      return;
    }
    this.#missedPongs++;
    this.#socket?.ping();
  }

  /** Replaces the connection at once, whatever state it seems to be in. */
  renew(): void {
    if (this.#stopped) return;
    this.#attempt = 0;
    const socket = this.#socket;
    if (socket && socket.readyState !== WebSocket.CLOSED) {
      this.#renewing = true;
      socket.terminate();
    } else {
      clearTimeout(this.#retry);
      this.start();
    }
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#retry);
    const socket = this.#socket;
    if (!socket || socket.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      const force = setTimeout(() => {
        socket.terminate();
      }, 1_000);
      socket.once('close', () => {
        clearTimeout(force);
        resolve();
      });
      socket.close(1000);
    });
  }

  /** Frames may carry secrets, so a bad one is logged by its problems only, never its content. */
  #parse(data: RawData): ControlFrame | null {
    let json: unknown;
    try {
      json = JSON.parse((data as Buffer).toString());
    } catch {
      this.#options.log.error('received a frame that is not JSON');
      return null;
    }
    const result = ControlFrame.safeParse(json);
    if (result.success) return result.data;
    const problems = result.error.issues.map((issue) => ({ path: issue.path.join('.'), code: issue.code }));
    this.#options.log.error({ problems }, 'received an invalid frame');
    return null;
  }
}
