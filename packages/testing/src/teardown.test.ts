import { once } from 'node:events';
import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { expect, it } from 'vitest';
import { teardownStep } from './teardown.ts';

it('says what is open when a teardown takes long', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const arrived = once(server, 'connection');
  const silent = connect(port, '127.0.0.1');
  await arrived;
  const printed: string[] = [];
  const print = (text: string) => {
    printed.push(text);
    silent.destroy();
  };
  const closed = new Promise((resolve) => server.close(resolve));
  await teardownStep('the server', closed, { slowMs: 50, print });
  expect(printed[0]).toContain('the server takes longer than 50 ms');
  expect(printed[0]).toMatch(
    new RegExp(`socket port ${String(port)} from \\d+, 0 bytes .*never sent a request`),
  );
  expect(printed[1]).toMatch(/^teardown: the server ended after \d+ ms$/);
});

it('says nothing about one that is quick', async () => {
  const printed: string[] = [];
  await teardownStep('nothing', Promise.resolve(), { print: (text) => printed.push(text) });
  expect(printed).toEqual([]);
});
