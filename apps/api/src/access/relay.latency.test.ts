import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { StoredGrant } from '@yoke/db';
import { Samples } from '@yoke/domain';
import { afterEach, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { DEFAULT_TIMINGS } from '../dependencies.ts';
import { AccessRelay } from './relay.ts';

/** What the relay may add to a key and its echo, in milliseconds. Both pass it once, so this is two passes. */
const BUDGET = { p50: 4, p95: 12 };
const KEYS = 200;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** Both ends of one real connection, as the api accepts them. */
async function connection(): Promise<{ near: WebSocket; far: WebSocket }> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false });
  await once(server, 'listening');
  const far = new WebSocket(`ws://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
  const [near] = (await once(server, 'connection')) as [WebSocket];
  if (far.readyState !== WebSocket.OPEN) await once(far, 'open');
  cleanups.push(() => {
    far.terminate();
    server.close();
  });
  return { near, far };
}

/** One key after the other, each when the last one is back. */
async function echoes(typist: WebSocket): Promise<Samples> {
  const times = new Samples(KEYS);
  for (let index = 0; index < KEYS; index++) {
    const since = performance.now();
    typist.send(Buffer.from('x'), { binary: true });
    await once(typist, 'message');
    times.add(performance.now() - since);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  return times;
}

const echo = (socket: WebSocket) =>
  socket.on('message', (data: Buffer, isBinary) => {
    if (isBinary) socket.send(data, { binary: true });
  });

it('stays within what a relay may add to the distance', async () => {
  // The same two connections without the relay, for what this computer takes anyway.
  const direct = await connection();
  echo(direct.near);
  const alone = await echoes(direct.far);

  const [browser, machine] = [await connection(), await connection()];
  echo(machine.far);
  const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
  const relay = new AccessRelay({
    tenant: { organizationId: 'org' },
    grant: {
      ...{ id: 'grant', kind: 'terminal', sessionId: 'session', webSessionId: 'sign-in' },
      ...{ parentGrantId: null, viewOnly: false },
      expiresAt: new Date(Date.now() + 3_600_000),
    } as StoredGrant,
    dependsOn: new Set(['grant']),
    browser: browser.near,
    flows: false,
    clock: { now: () => new Date() },
    timings: DEFAULT_TIMINGS,
    idleTimeoutMs: 60_000,
    log: quiet as never,
    check: () => Promise.resolve({ end: null, inputIsActivity: true }),
    onActivity: () => Promise.resolve(),
    onConnected: () => Promise.resolve(),
    onEnded: () => Promise.resolve(),
  });
  cleanups.push(() => {
    relay.end('closed');
  });
  const ready = once(browser.far, 'message');
  relay.attachMachine(machine.near);
  machine.far.send('{"type":"opened"}');
  await ready;
  const relayed = await echoes(browser.far);
  for (const [name, share] of [
    ['p50', 0.5],
    ['p95', 0.95],
  ] as const) {
    expect((relayed.at(share) ?? Infinity) - (alone.at(share) ?? 0), name).toBeLessThan(BUDGET[name]);
  }
});
