import { once } from 'node:events';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';

export interface SlowNetworkOptions {
  /** Where it leads, on 127.0.0.1. */
  port: number;
  /** Added in each direction, so a round trip takes twice as long. */
  oneWayMs: number;
  /** Up to this much more for each piece. TCP keeps the order, so one late piece holds up the next. */
  jitterMs?: number;
  bytesPerSecond?: number;
}

/**
 * A network in front of a local port: what goes in comes out later, in order, no faster than the line, and
 * nobody can push more into it than fits on the line and a router's queue.
 */
export class SlowNetwork {
  readonly #server = createServer((near) => {
    this.#join(near);
  });
  readonly #sockets = new Set<Socket>();
  readonly #options: Required<SlowNetworkOptions>;
  port = 0;

  private constructor(options: SlowNetworkOptions) {
    this.#options = { jitterMs: 0, bytesPerSecond: 12_500_000, ...options };
  }

  static async start(options: SlowNetworkOptions): Promise<SlowNetwork> {
    const network = new SlowNetwork(options);
    network.#server.listen(0, '127.0.0.1');
    await once(network.#server, 'listening');
    network.port = (network.#server.address() as AddressInfo).port;
    return network;
  }

  get url(): string {
    return `http://127.0.0.1:${String(this.port)}`;
  }

  /** Every connection breaks without a goodbye. New ones work. */
  cut(): void {
    for (const socket of this.#sockets) socket.destroy();
  }

  async close(): Promise<void> {
    this.cut();
    this.#server.close();
    await once(this.#server, 'close');
  }

  #join(near: Socket): void {
    const far = connect({ host: '127.0.0.1', port: this.#options.port });
    for (const socket of [near, far]) {
      this.#sockets.add(socket);
      socket.setNoDelay(true);
      socket.on('error', () => undefined);
      socket.on('close', () => {
        this.#sockets.delete(socket);
        near.destroy();
        far.destroy();
      });
    }
    this.#carry(near, far);
    this.#carry(far, near);
  }

  #carry(from: Socket, to: Socket): void {
    const { oneWayMs, jitterMs, bytesPerSecond } = this.#options;
    const fits = (bytesPerSecond * oneWayMs) / 1000 + 256 * 1024;
    let underWay = 0;
    let lineFreeAt = 0;
    let arrivedAt = 0;
    // Timers of different lengths may fire in another order than they are due.
    const onLine: (() => void)[] = [];
    const later = (bytes: number, deliver: () => void) => {
      lineFreeAt = Math.max(lineFreeAt, performance.now()) + (bytes / bytesPerSecond) * 1000;
      arrivedAt = Math.max(arrivedAt, lineFreeAt + oneWayMs + Math.random() * jitterMs);
      onLine.push(deliver);
      setTimeout(() => onLine.shift()?.(), arrivedAt - performance.now());
    };
    from.on('data', (data) => {
      underWay += data.length;
      if (underWay > fits) from.pause();
      later(data.length, () => {
        const taken = () => {
          underWay -= data.length;
          if (underWay <= fits) from.resume();
        };
        if (to.destroyed || to.write(data)) taken();
        else to.once('drain', taken);
      });
    });
    from.on('end', () => {
      later(0, () => {
        to.end();
      });
    });
  }
}
