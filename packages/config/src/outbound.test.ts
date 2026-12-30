import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOutboundFetch, OutboundError } from './outbound.ts';

let server: Server;
let base: string;
const seen: string[] = [];
beforeAll(async () => {
  server = createServer((request, response) => {
    seen.push(`${request.method ?? ''} ${request.url ?? ''}`);
    if (request.url === '/redirect') response.writeHead(302, { location: '/target' }).end();
    else if (request.url === '/large') response.end('x'.repeat(5_000));
    else if (request.url === '/slow') response.write('x');
    else response.end('fine');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const limits = { allowPrivate: true, timeoutMs: 300, maxResponseBytes: 1_000 };
const reasonOf = async (answer: Promise<Response>) => {
  const error: unknown = await answer.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  return error instanceof OutboundError ? error.reason : error;
};

describe('requests to addresses that others chose', () => {
  const fetch = createOutboundFetch(limits);

  it('return the answer', async () => {
    const response = await fetch(`${base}/`, { method: 'POST', body: new URLSearchParams({ a: 'b' }) });
    expect([response.status, await response.text()]).toEqual([200, 'fine']);
  });

  it('do not follow redirects', async () => {
    const response = await fetch(`${base}/redirect`);
    expect([response.status, response.headers.get('location')]).toEqual([302, '/target']);
    expect(seen).not.toContain('GET /target');
  });

  it('end when the answer is too long or takes too long, the body included', async () => {
    expect(await reasonOf(fetch(`${base}/large`))).toBe('too_large');
    expect(await reasonOf(fetch(`${base}/slow`))).toBe('timeout');
    expect(await reasonOf(fetch('http://127.0.0.1:9/'))).toBe('unreachable');
  });

  it('say so when the name does not exist', async () => {
    const guarded = createOutboundFetch({ ...limits, allowPrivate: false, timeoutMs: 4_000 });
    expect(await reasonOf(guarded('https://missing.invalid/'))).toBe('unreachable');
  });

  it('never connect to a private address, whether it is written out or looked up', async () => {
    const guarded = createOutboundFetch({ ...limits, allowPrivate: false, timeoutMs: 5_000 });
    const { port } = server.address() as AddressInfo;
    const before = seen.length;
    for (const url of [
      `${base}/`,
      `https://127.0.0.1:${String(port)}/`,
      `https://[::1]:${String(port)}/`,
      'https://169.254.169.254/latest/meta-data',
      // Passes every check of the text: only the lookup shows where it leads.
      `https://localhost:${String(port)}/`,
    ]) {
      expect(await reasonOf(guarded(url)), url).toBe('address_not_allowed');
    }
    expect(seen).toHaveLength(before);
  });
});
