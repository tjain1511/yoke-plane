import { once } from 'node:events';
import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { expect, it } from 'vitest';
import { dropConnectionsAfter } from './shutdown.ts';

it('closes a server although a client opened a connection and never sent a request', async () => {
  const server = createServer((_request, response) => response.end('ok')).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const arrived = once(server, 'connection');
  const silent = connect((server.address() as AddressInfo).port, '127.0.0.1');
  await arrived;
  const dropped = once(silent, 'close');
  const closed = once(server, 'close');
  silent.resume();
  dropConnectionsAfter(server, 20);
  server.close();
  await closed;
  await dropped;
  expect(silent.bytesWritten).toBe(0);
});
