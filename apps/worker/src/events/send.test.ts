import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { verifySignature } from '@yoke/secrets';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEventSender, type OutgoingEvent } from './send.ts';

const SECRET = 'synthetic-receiver-secret';
const requests: { url: string; headers: IncomingHttpHeaders; body: string }[] = [];
let answer = { status: 200, headers: {}, hang: false };

const receiver = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    requests.push({
      url: request.url ?? '',
      headers: request.headers,
      body: Buffer.concat(chunks).toString(),
    });
    if (!answer.hang) response.writeHead(answer.status, answer.headers).end('internal words');
  });
});
let port: number;
beforeAll(async () => {
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  ({ port } = receiver.address() as AddressInfo);
});
beforeEach(() => {
  requests.length = 0;
  answer = { status: 200, headers: {}, hang: false };
});
afterAll(() => {
  receiver.close();
  receiver.closeAllConnections();
});

const event = (extra: Partial<OutgoingEvent> = {}): OutgoingEvent => ({
  url: `http://127.0.0.1:${String(port)}/in`,
  secret: SECRET,
  deliveryId: 'delivery',
  eventId: 'event',
  eventType: 'turn.completed',
  body: '{"id":"event","text":"größer"}',
  now: new Date(),
  ...extra,
});
const anywhere = createEventSender({ allowPrivate: true, timeoutMs: 300 });
const publicOnly = createEventSender({ allowPrivate: false, timeoutMs: 4_000 });

describe('sending an event', () => {
  it('signs exactly what it sends', async () => {
    const now = new Date();
    expect(await anywhere(event({ now }))).toEqual({ ok: true, responseStatus: 200 });
    const [request] = requests;
    expect(request?.headers).toMatchObject({
      'content-type': 'application/json',
      'yoke-event-id': 'event',
      'yoke-event-type': 'turn.completed',
      'yoke-delivery-id': 'delivery',
    });
    const signed = {
      header: request?.headers['yoke-signature'],
      body: Buffer.from(request?.body ?? ''),
      secrets: [SECRET],
      now,
    };
    expect(verifySignature('yoke_v1', signed)).toMatchObject({ ok: true });
    expect(JSON.stringify(request)).not.toContain(SECRET);
  });

  it('reports failures without what the receiver said', async () => {
    answer.status = 500;
    const refused = await anywhere(event());
    expect(refused).toEqual({ ok: false, responseStatus: 500, error: 'answered with status 500' });
    answer.hang = true;
    expect(await anywhere(event())).toEqual({ ok: false, responseStatus: null, error: 'no answer in time' });
    expect(await anywhere(event({ url: 'http://127.0.0.1:1/' }))).toEqual({
      ok: false,
      responseStatus: null,
      error: 'could not connect',
    });
  });

  it('reports a receiver whose name does not exist', async () => {
    expect(await publicOnly(event({ url: 'https://missing.invalid/' }))).toEqual({
      ok: false,
      responseStatus: null,
      error: 'could not connect',
    });
  });

  it('follows no redirect', async () => {
    answer = { status: 307, headers: { location: `http://127.0.0.1:${String(port)}/other` }, hang: false };
    expect(await anywhere(event())).toMatchObject({ ok: false, responseStatus: 307 });
    expect(requests.map(({ url }) => url)).toEqual(['/in']);
  });

  it.each([
    'http://example.test/',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/',
    // Decimal and short forms of 127.0.0.1.
    'https://2130706433/',
    'https://127.1/',
    // Resolved only when connecting.
    'https://localhost/',
  ])('does not reach %s', async (url) => {
    const target = url.endsWith('localhost/') ? `https://localhost:${String(port)}/` : url;
    expect(await publicOnly(event({ url: target }))).toEqual({
      ok: false,
      responseStatus: null,
      error: 'the address is not allowed',
    });
    expect(requests).toEqual([]);
  });
});
