import { createRegistry, Histogram, LONG_BUCKETS, mayReadMetrics } from '@yoke/config/metrics';
import type { FastifyInstance } from 'fastify';
import type { GatewayConfig } from './config.ts';

// No label names a connector, a tool or whom they belong to: their number has no limit.
const registry = createRegistry('gateway');
const registers = [registry];

/**
 * - `ok`, `tool_error`: the connector ran the tool, and says how that went.
 * - `failed`: the connector did not answer as it should.
 * - `refused`: a rule, a missing credential or the end of the turn.
 * - `declined`, `expired`: the answer to an approval, or none.
 * - `cancelled`: the harness gave up.
 */
export type CallOutcome =
  'ok' | 'tool_error' | 'failed' | 'refused' | 'declined' | 'expired' | 'cancelled' | 'internal_error';

export const calls = new Histogram({
  name: 'yoke_gateway_call_duration_seconds',
  help: 'Calls of connector tools by outcome, with the wait for an approval.',
  labelNames: ['outcome'] as const,
  buckets: LONG_BUCKETS,
  registers,
});

export function registerMetrics(
  app: FastifyInstance,
  { YOKE_METRICS_TOKEN: token }: Pick<GatewayConfig, 'YOKE_METRICS_TOKEN'>,
): void {
  app.get('/metrics', async (request, reply) => {
    const { remoteAddress } = request.raw.socket;
    if (!mayReadMetrics(token, { remoteAddress, headers: request.headers })) return reply.code(401).send();
    return reply.type(registry.contentType).send(await registry.metrics());
  });
}
