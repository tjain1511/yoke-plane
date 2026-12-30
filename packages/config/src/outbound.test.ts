import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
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

/** One value of a certificate: its tag, its length, its content. */
function der(tag: number, ...content: Uint8Array[]): Buffer {
  const body = Buffer.concat(content);
  const { length } = body;
  const size = length < 128 ? [length] : [0x82, length >> 8, length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
}
const hex = (value: string) => Buffer.from(value, 'hex');
/** A certificate for 127.0.0.1 that nobody but itself vouches for. */
function selfSigned(): { cert: string; key: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const algorithm = der(0x30, hex('06082a8648ce3d040302'));
  const name = der(0x30, der(0x31, der(0x30, hex('0603550403'), der(0x0c, Buffer.from('test')))));
  const extension = (id: string, value: Buffer) => der(0x30, hex(`0603551d${id}`), der(0x04, value));
  const content = der(
    0x30,
    der(0xa0, hex('020102')),
    hex('020101'),
    algorithm,
    name,
    der(0x30, der(0x17, Buffer.from('200101000000Z')), der(0x17, Buffer.from('490101000000Z'))),
    name,
    publicKey.export({ format: 'der', type: 'spki' }),
    der(
      0xa3,
      der(
        0x30,
        extension('11', der(0x30, der(0x87, Buffer.from([127, 0, 0, 1])))),
        extension('13', der(0x30, hex('0101ff'))),
      ),
    ),
  );
  const signature = der(0x03, hex('00'), sign('sha256', content, privateKey));
  const bytes = der(0x30, content, algorithm, signature).toString('base64');
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${bytes.replaceAll(/.{64}/g, '$&\n')}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
}

it('trusts the authority that it is given, and only for that request', async () => {
  const own = selfSigned();
  const secure = createSecureServer(own, (_, response) => response.end('fine')).listen(0, '127.0.0.1');
  await once(secure, 'listening');
  try {
    const url = `https://127.0.0.1:${String((secure.address() as AddressInfo).port)}/`;
    const fetch = createOutboundFetch({ ...limits, timeoutMs: 4_000 });
    expect(await reasonOf(fetch(url))).toBe('not_trusted');
    expect(await (await fetch(url, { ca: own.cert })).text()).toBe('fine');
    expect(await reasonOf(fetch(url, { ca: selfSigned().cert }))).toBe('not_trusted');
    expect(await reasonOf(fetch(url))).toBe('not_trusted');
    // It does not open private addresses.
    const guarded = createOutboundFetch({ ...limits, allowPrivate: false });
    expect(await reasonOf(guarded(url, { ca: own.cert }))).toBe('address_not_allowed');
  } finally {
    secure.closeAllConnections();
    secure.close();
  }
});
