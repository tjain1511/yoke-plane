import { AddressNotAllowedError, isPrivateAddress, publicLookup } from '@yoke/config';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { connect, isIP, type LookupFunction, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

/**
 * Between the vendors' programs and the addresses that people of a tenant entered. What an address leads to
 * is decided when the connection is made, as for everything else that connects out (`createOutboundFetch`),
 * so that nobody reaches this installation's own network through a program that runs here.
 */
export class OutboundProxy {
  readonly #server: Server;
  readonly #sockets = new Set<Socket>();
  #hasRefused = false;

  private constructor(allowPrivate: boolean) {
    const lookup: { lookup?: LookupFunction } = allowPrivate ? {} : { lookup: publicLookup };
    const isAllowed = (hostname: string) => {
      const host = hostname.replace(/^\[|\]$/g, '');
      return allowPrivate || isIP(host) === 0 || !isPrivateAddress(host);
    };
    // Without TLS only inside one's own network.
    this.#server = createServer((request, response) => {
      const url = URL.parse(request.url ?? '');
      if (!allowPrivate || url?.protocol !== 'http:') {
        this.#hasRefused = true;
        response.writeHead(403).end();
        return;
      }
      const { method, headers } = request;
      const onward = httpRequest(url, { method, headers }, (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      });
      onward.on('error', () => {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
      response.on('close', () => onward.destroy());
      request.pipe(onward);
    });
    this.#server.on('connect', (request, socket: Socket, head) => {
      const target = URL.parse(`https://${request.url ?? ''}`);
      const refuse = (status: string) => {
        this.#hasRefused ||= status.startsWith('403');
        socket.end(`HTTP/1.1 ${status}\r\n\r\n`);
      };
      socket.on('error', () => undefined);
      if (!target || !isAllowed(target.hostname)) {
        refuse('403 Forbidden');
        return;
      }
      const host = target.hostname.replace(/^\[|\]$/g, '');
      const onward = connect({ host, port: Number(target.port || 443), ...lookup });
      let isThrough = false;
      onward.once('connect', () => {
        isThrough = true;
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) onward.write(head);
        socket.pipe(onward).pipe(socket);
      });
      onward.on('error', (error) => {
        if (isThrough) socket.destroy();
        else refuse(error instanceof AddressNotAllowedError ? '403 Forbidden' : '502 Bad Gateway');
      });
      onward.once('close', () => socket.destroy());
      socket.once('close', () => onward.destroy());
    });
    this.#server.on('connection', (socket) => {
      this.#sockets.add(socket);
      socket.once('close', () => this.#sockets.delete(socket));
    });
  }

  /** Listens on this machine alone. */
  static async start(allowPrivate: boolean): Promise<OutboundProxy> {
    const proxy = new OutboundProxy(allowPrivate);
    await new Promise<void>((resolve, reject) => {
      proxy.#server.once('error', reject);
      proxy.#server.listen(0, '127.0.0.1', resolve);
    });
    return proxy;
  }

  /** Whether an address was asked for that is not allowed here. */
  get hasRefused(): boolean {
    return this.#hasRefused;
  }

  get url(): string {
    return `http://127.0.0.1:${String((this.#server.address() as AddressInfo).port)}`;
  }

  /** Safe to repeat. */
  async close(): Promise<void> {
    const closed = new Promise((resolve) => this.#server.close(resolve));
    for (const socket of this.#sockets) socket.destroy();
    await closed;
  }
}
