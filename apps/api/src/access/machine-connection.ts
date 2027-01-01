import { EventEmitter } from 'node:events';
import { Duplex, Readable } from 'node:stream';
import {
  type AccessClientFrame,
  type AccessEndReason,
  AccessServerFrame,
  MAX_ACCESS_FRAME_BYTES,
  PROCESS_STREAM,
} from '@yoke/contracts';
import type { RawData } from 'ws';
import type { AccessEnd } from './relay.ts';

const [OPEN, CLOSED] = [1, 3];

/** Why a connection to a machine is over before its work was. */
export class MachineConnectionError extends Error {
  override readonly name = 'MachineConnectionError';
  readonly reason: AccessEndReason;
  constructor(reason: AccessEndReason) {
    super(`the connection to the machine ended: ${reason}`);
    this.reason = reason;
  }
}

export interface ProcessEnd {
  code: number | null;
  signal: string | null;
}

/**
 * One connection to a port or a process of a machine, for a program in the api: the HTTP client of a page
 * or the SSH server. `far` is what the relay holds in place of a browser's socket. Emits `open` when the
 * machine has opened its side, and `exit` with a `ProcessEnd` when a process has ended.
 */
export class MachineConnection extends Duplex {
  readonly far: NearEnd;
  /** Of a process. Nothing ever comes from it for a port. */
  readonly stderr: Readable;
  readonly #isProcess: boolean;
  #reason: AccessEndReason | undefined;
  #sent: (() => void)[] = [];
  #errorsSent: (() => void)[] = [];

  constructor({ isProcess = false }: { isProcess?: boolean } = {}) {
    super({ highWaterMark: 64 * 1024 });
    this.#isProcess = isProcess;
    this.stderr = new Readable({
      read: () => {
        for (const sent of this.#errorsSent.splice(0)) sent();
      },
    });
    this.far = new NearEnd({
      receive: (data, sent) => {
        if (this.destroyed || this.readableEnded) return;
        const isError = isProcess && data[0] === PROCESS_STREAM.stderr;
        (isError ? this.#errorsSent : this.#sent).push(sent);
        (isError ? this.stderr : this).push(isProcess ? data.subarray(1) : data);
      },
      buffered: () => this.readableLength + this.stderr.readableLength,
      tell: (frame) => {
        if (frame.type === 'ended') this.#reason = frame.reason;
        else if (frame.type === 'ready') this.emit('open');
        else if (frame.type === 'exit') this.emit('exit', { code: frame.code, signal: frame.signal });
      },
      finish: () => {
        this.stderr.push(null);
        // The end of an answer without a length is the end of the connection.
        if (this.destroyed) return;
        if (this.#reason === 'closed') this.push(null);
        else this.destroy(new MachineConnectionError(this.#reason ?? 'machine_unreachable'));
      },
    });
  }

  resize(cols: number, rows: number): void {
    this.far.control({ type: 'resize', cols, rows });
  }

  override _read(): void {
    for (const sent of this.#sent.splice(0)) sent();
  }
  override _write(chunk: Buffer, _encoding: string, done: (error?: Error | null) => void): void {
    this.far.deliver(chunk, done);
  }
  override _final(done: () => void): void {
    // A process may have more to say after its input is over. A connection to a port cannot be closed halfway.
    if (this.#isProcess) this.far.control({ type: 'eof' });
    else this.far.hangUp();
    done();
  }
  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    this.far.hangUp();
    this.stderr.destroy();
    done(error);
  }

  // What Node's HTTP client asks of a socket. The relay has the timers.
  setKeepAlive = (): this => this;
  setNoDelay = (): this => this;
  setTimeout = (): this => this;
  ref = (): this => this;
  unref = (): this => this;
}

interface NearSide {
  receive: (data: Buffer, sent: () => void) => void;
  buffered: () => number;
  tell: (frame: AccessServerFrame) => void;
  finish: () => void;
}

/** Behaves like the WebSocket of a browser that is on the other side of the relay. */
class NearEnd extends EventEmitter implements AccessEnd {
  readonly #side: NearSide;
  /** What was sent while the relay does not listen, in order. */
  readonly #waiting: (() => void)[] = [];
  readyState = OPEN;
  isPaused = false;

  constructor(side: NearSide) {
    super();
    this.#side = side;
  }

  get bufferedAmount(): number {
    return this.#side.buffered();
  }
  pause(): void {
    this.isPaused = true;
  }
  resume(): void {
    this.isPaused = false;
    for (let next = this.#next(); next; next = this.#next()) next();
  }
  /** What waits is passed until the relay pauses again. */
  #next() {
    return this.isPaused ? undefined : this.#waiting.shift();
  }
  /** It is in this process, so it is there. */
  ping(data: string): void {
    queueMicrotask(() => this.emit('pong', Buffer.from(data)));
  }
  send(data: string | Buffer, _options?: { binary: true }, sent: () => void = () => undefined): void {
    if (typeof data === 'string') this.#side.tell(AccessServerFrame.parse(JSON.parse(data)));
    else this.#side.receive(data, sent);
  }
  close(): void {
    if (this.readyState === CLOSED) return;
    this.#side.finish();
    this.hangUp();
  }
  terminate(): void {
    this.close();
  }

  /** Bytes for the machine. */
  deliver(chunk: Buffer, done: () => void): void {
    this.#inOrder(() => {
      for (let from = 0; from < chunk.length; from += MAX_ACCESS_FRAME_BYTES) {
        const piece: RawData = chunk.subarray(from, from + MAX_ACCESS_FRAME_BYTES);
        this.emit('message', piece, true);
      }
      done();
    });
  }
  control(frame: AccessClientFrame): void {
    this.#inOrder(() => this.emit('message', Buffer.from(JSON.stringify(frame)), false));
  }
  #inOrder(pass: () => void): void {
    if (this.isPaused || this.#waiting.length > 0) this.#waiting.push(pass);
    else pass();
  }
  /** This side has gone. */
  hangUp(): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.emit('close', 1000);
  }
}
