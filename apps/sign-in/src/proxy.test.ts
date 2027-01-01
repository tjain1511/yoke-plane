import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { OutboundProxy } from './proxy.ts';

let inside: Server;
let port: number;
let proxy: OutboundProxy | undefined;
let asked: number;
beforeEach(async () => {
  asked = 0;
  inside = createServer((_request, response) => {
    asked += 1;
    response.end('inside');
  });
  await new Promise<void>((resolve) => inside.listen(0, '127.0.0.1', resolve));
  ({ port } = inside.address() as AddressInfo);
});
afterEach(async () => {
  await proxy?.close();
  inside.closeAllConnections();
  inside.close();
});

/** Sends exactly this to the proxy, and returns all that comes back until it has `until`. */
async function say(text: string, until: RegExp, then = ''): Promise<string> {
  const socket = connect(Number(new URL(proxy?.url ?? '').port), '127.0.0.1');
  let heard = '';
  socket.on('error', () => undefined);
  socket.setEncoding('utf8').write(text);
  for await (const chunk of socket) {
    heard += String(chunk);
    if (then !== '') socket.write(then);
    then = '';
    if (until.test(heard)) break;
  }
  socket.destroy();
  return heard;
}
const through = (host: string) => `CONNECT ${host} HTTP/1.1\r\nhost: ${host}\r\n\r\n`;
const get = 'GET / HTTP/1.1\r\nhost: inside\r\nconnection: close\r\n\r\n';

it('leads only to public addresses, however they are written', async () => {
  proxy = await OutboundProxy.start(false);
  const own = String(port);
  for (const host of [`127.0.0.1:${own}`, `localhost:${own}`, `[::1]:${own}`, `2130706433:${own}`]) {
    expect(await say(through(host), /\r\n\r\n/)).toMatch(/^HTTP\/1.1 (403|502)/);
  }
  const plain = `GET http://127.0.0.1:${own}/ HTTP/1.1\r\nhost: inside\r\n\r\n`;
  expect(await say(plain, /\r\n\r\n/)).toMatch(/^HTTP\/1.1 403/);
  expect(asked).toBe(0);
});

it('leads to private ones where the installation allows them', async () => {
  proxy = await OutboundProxy.start(true);
  expect(await say(through(`127.0.0.1:${String(port)}`), /inside/, get)).toContain('inside');
  const plain = `GET http://127.0.0.1:${String(port)}/ HTTP/1.1\r\nhost: inside\r\nconnection: close\r\n\r\n`;
  expect(await say(plain, /inside/)).toContain('inside');
  expect(asked).toBe(2);
});
