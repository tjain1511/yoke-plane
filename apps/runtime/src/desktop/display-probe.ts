import { once } from 'node:events';
import { connect, type Socket } from 'node:net';

/** X11, little-endian, version 11, without a key: the display takes connections of its own user. */
const HELLO = Buffer.from([0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
/** `GetInputFocus`, the smallest question there is. Its answer has 32 bytes. */
const QUESTION = Buffer.from([43, 0, 1, 0]);
const ANSWER_BYTES = 32;
const LIMIT_MS = 1_000;

/**
 * Measures how long the display takes to answer. One program is both the display and the VNC server, with one
 * loop for everything, so this is also how long somebody at the desktop waits for it, without the network.
 */
export class DisplayProbe {
  readonly #path: string;
  #socket: Socket | undefined;
  #busy = false;

  /** `display`: for example `:1`. */
  constructor(display: string) {
    this.#path = `/tmp/.X11-unix/X${display.slice(1)}`;
  }

  /** Null when it does not answer in time, or is still being asked. */
  async ask(): Promise<number | null> {
    if (this.#busy) return null;
    this.#busy = true;
    const signal = AbortSignal.timeout(LIMIT_MS);
    try {
      const socket = (this.#socket ??= await greet(this.#path, signal));
      const since = performance.now();
      socket.write(QUESTION);
      await take(socket, ANSWER_BYTES, signal);
      return performance.now() - since;
    } catch {
      this.close();
      return null;
    } finally {
      this.#busy = false;
    }
  }

  close(): void {
    this.#socket?.destroy();
    this.#socket = undefined;
  }
}

async function greet(path: string, signal: AbortSignal): Promise<Socket> {
  const socket = connect(path);
  socket.on('error', () => undefined);
  try {
    await once(socket, 'connect', { signal });
    socket.write(HELLO);
    const head = await take(socket, 8, signal);
    if (head[0] !== 1) throw new Error('the display refused the connection');
    await take(socket, head.readUInt16LE(6) * 4, signal);
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

async function take(socket: Socket, length: number, signal: AbortSignal): Promise<Buffer> {
  for (;;) {
    const chunk = socket.read(length) as Buffer | null;
    if (chunk?.length === length) return chunk;
    if (chunk || socket.destroyed) throw new Error('the display hung up');
    await once(socket, 'readable', { signal });
  }
}
