import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { createHealthServer } from './health-server.ts';

it('lists local machines only when it is given a way to', async () => {
  const machines = [{ machineKey: 'a:1', state: 'running' }];
  for (const [list, status] of [
    [() => Promise.resolve(machines), 200],
    [undefined, 404],
  ] as const) {
    const server = createHealthServer(() => ({}), { localMachines: list }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${String(port)}/debug/machines`);
      expect(response.status).toBe(status);
      if (status === 200) expect(await response.json()).toEqual({ items: machines });
    } finally {
      server.close();
    }
  }
});

it('shows metrics only to those who have the token', async () => {
  const token = 'synthetic-metrics-token';
  const metrics = { token, read: () => Promise.resolve('yoke_probe 1') };
  const server = createHealthServer(() => ({}), { metrics }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as AddressInfo;
    const ask = (authorization: string) =>
      fetch(`http://127.0.0.1:${String(port)}/metrics`, { headers: { authorization } });
    expect((await ask('Bearer wrong')).status).toBe(401);
    const response = await ask(`Bearer ${token}`);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toBe('yoke_probe 1');
  } finally {
    server.close();
  }
});
