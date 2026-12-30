import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';
import { type AccessEndReason, AccessServerFrame, MAX_ACCESS_FRAME_BYTES } from '@yoke/contracts';
import type { RawData } from 'ws';
import type { AccessEnd } from './relay.ts';

const [OPEN, CLOSED] = [1, 3];

/** Why a connection to a port is over before its work was. */
export class PageConnectionError extends Error {
  override readonly name = 'PageConnectionError';
  readonly reason: AccessEndReason;
  constructor(reason: AccessEndReason) {
    super(`the connection to the machine ended: ${reason}`);
    this.reason = reason;
  }
}

/**
 * One connection to a port of a machine, as the HTTP client of the api uses it. `far` is what the
 * relay holds in place of a browser's socket.
 */
export class PageConnection extends Duplex {
  readonly far: PageEnd;
  #reason: AccessEndReason | undefined;
  #sent: (() => void)[] = [];

  constructor() {
    super({ highWaterMark: 64 * 1024 });
    this.far = new PageEnd({
      receive: (data, sent) => {
        if (this.destroyed || this.readableEnded) return;
        this.#sent.push(sent);
        this.push(data);
      },
      buffered: () => this.readableLength,
      tell: (frame) => {
        if (frame.type === 'ended') this.#reason = frame.reason;
      },
      finish: () => {
        // The end of an answer without a length is the end of the connection.
        if (this.destroyed) return;
        if (this.#reason === 'closed') this.push(null);
        else this.destroy(new PageConnectionError(this.#reason ?? 'machine_unreachable'));
      },
    });
  }

  override _read(): void {
    for (const sent of this.#sent.splice(0)) sent();
  }
  override _write(chunk: Buffer, _encoding: string, done: (error?: Error | null) => void): void {
    this.far.deliver(chunk, done);
  }
  override _final(done: () => void): void {
    this.far.hangUp();
    done();
  }
  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    this.far.hangUp();
    done(error);
  }

  // What Node's HTTP client asks of a socket. The relay has the timers.
  setKeepAlive = (): this => this;
  setNoDelay = (): this => this;
  setTimeout = (): this => this;
  ref = (): this => this;
  unref = (): this => this;
}

interface PageSide {
  receive: (data: Buffer, sent: () => void) => void;
  buffered: () => number;
  tell: (frame: AccessServerFrame) => void;
  finish: () => void;
}

/** Behaves like the WebSocket of a browser that is on the other side of the relay. */
class PageEnd extends EventEmitter implements AccessEnd {
  readonly #side: PageSide;
  readonly #waiting: { chunk: Buffer; done: () => void }[] = [];
  readyState = OPEN;
  isPaused = false;

  constructor(side: PageSide) {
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
    for (let next = this.#next(); next; next = this.#next()) {
      this.#pass(next.chunk);
      next.done();
    }
  }
  /** What waits is passed until the relay pauses again. */
  #next() {
    return this.isPaused ? undefined : this.#waiting.shift();
  }
  /** It is in this process, so it is there. */
  ping(): void {
    queueMicrotask(() => this.emit('pong'));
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
    if (this.isPaused) this.#waiting.push({ chunk, done });
    else {
      this.#pass(chunk);
      done();
    }
  }
  /** This side has gone. */
  hangUp(): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.emit('close', 1000);
  }
  #pass(chunk: Buffer): void {
    for (let from = 0; from < chunk.length; from += MAX_ACCESS_FRAME_BYTES) {
      const piece: RawData = chunk.subarray(from, from + MAX_ACCESS_FRAME_BYTES);
      this.emit('message', piece, true);
    }
  }
}
