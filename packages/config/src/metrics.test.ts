import { expect, it } from 'vitest';
import { Counter, createRegistry, mayReadMetrics } from './metrics.ts';

const from = (remoteAddress: string | undefined, headers = {}) => ({ remoteAddress, headers });

it('shows metrics to the same host only, when there is no token', () => {
  for (const address of ['127.0.0.1', '127.8.0.1', '::1', '::ffff:127.0.0.1']) {
    expect(mayReadMetrics(undefined, from(address)), address).toBe(true);
  }
  for (const address of [undefined, '', '10.0.0.1', '::ffff:10.0.0.1', 'fe80::1', '127.evil.test']) {
    expect(mayReadMetrics(undefined, from(address)), address).toBe(false);
  }
  // Then it comes from a proxy on this host, and nobody knows from where before.
  for (const name of ['x-forwarded-for', 'forwarded', 'via', 'x-real-ip']) {
    expect(mayReadMetrics(undefined, from('127.0.0.1', { [name]: '127.0.0.1' })), name).toBe(false);
  }
});

it('shows metrics to whoever has the token, when there is one', () => {
  const token = 'synthetic-metrics-token';
  expect(mayReadMetrics(token, from('10.0.0.1', { authorization: `Bearer ${token}` }))).toBe(true);
  for (const authorization of [undefined, '', token, 'Bearer wrong', `Bearer ${token}x`, `Basic ${token}`]) {
    expect(mayReadMetrics(token, from('127.0.0.1', { authorization })), authorization).toBe(false);
  }
});

it('names the service in every metric', async () => {
  const registry = createRegistry('test');
  new Counter({ name: 'yoke_probe_total', help: 'x', registers: [registry] }).inc();
  const text = await registry.metrics();
  expect(text).toContain('yoke_probe_total{service="test"} 1');
  expect(text).toContain('process_resident_memory_bytes{service="test"}');
});
