import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';
import { collectDefaultMetrics, Registry } from 'prom-client';
import { z } from 'zod';

export { Counter, Gauge, Histogram } from 'prom-client';

export const metricsEnv = z.object({
  /**
   * What a scraper sends to `GET /metrics` as a bearer token. Without it, only requests from the same
   * host are answered, and none that a proxy passed on.
   */
  YOKE_METRICS_TOKEN: z.string().min(16).optional(),
});

/** From a hundredth of a second to an hour, for work whose length differs that much. */
export const LONG_BUCKETS = [0.01, 0.05, 0.25, 1, 5, 15, 60, 300, 900, 3_600];

/** The metrics of one service, those of its process included. */
export function createRegistry(service: string): Registry {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry });
  return registry;
}

const digest = (text: string) => createHash('sha256').update(text).digest();
const FORWARDED = ['forwarded', 'via', 'x-forwarded-for', 'x-real-ip'];

function isLoopback(address: string | undefined): boolean {
  const plain = address?.replace(/^::ffff:/, '') ?? '';
  return plain === '::1' || (isIP(plain) === 4 && plain.startsWith('127.'));
}

/** `remoteAddress` has to be the socket's, not what a header says. */
export function mayReadMetrics(
  token: string | undefined,
  { remoteAddress, headers }: { remoteAddress: string | undefined; headers: IncomingHttpHeaders },
): boolean {
  if (token === undefined) {
    return isLoopback(remoteAddress) && FORWARDED.every((name) => headers[name] === undefined);
  }
  const [, sent] = /^Bearer (\S+)$/.exec(headers.authorization ?? '') ?? [];
  return sent !== undefined && timingSafeEqual(digest(sent), digest(token));
}
