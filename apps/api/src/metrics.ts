import {
  Counter,
  createRegistry,
  Gauge,
  Histogram,
  LONG_BUCKETS,
  mayReadMetrics,
} from '@yoke/config/metrics';
import type { FastifyInstance } from 'fastify';
import type { ApiConfig } from './config.ts';

// One set for the process. No label names an organization, a person or a session: their number has no
// limit, and whoever reads metrics may not know them.
const registry = createRegistry('api');
const registers = [registry];

const requests = new Histogram({
  name: 'yoke_http_request_duration_seconds',
  help: 'Requests by route and status. Without event streams, which last as long as somebody looks.',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 10, 30],
  registers,
});
/** Also counts what a limit refused: `rate_limited`, `quota_exceeded`, `budget_exceeded`. */
export const refusals = new Counter({
  name: 'yoke_api_errors_total',
  help: 'Requests that were answered with an error, by its code.',
  labelNames: ['code'] as const,
  registers,
});
export const turnDuration = new Histogram({
  name: 'yoke_turn_duration_seconds',
  help: 'Turns that a machine finished, from when they were sent to it.',
  labelNames: ['harness', 'outcome'] as const,
  buckets: LONG_BUCKETS,
  registers,
});
export const turnsGivenUp = new Counter({
  name: 'yoke_turns_given_up_total',
  help: 'Turns that the platform ended because they could not run.',
  registers,
});
export const machinesEnded = new Counter({
  name: 'yoke_machines_ended_total',
  help: 'Machines whose teardown began, by reason. `moved`: the session goes on at another provider.',
  labelNames: ['reason'] as const,
  registers,
});
export const runtimeConnections = new Gauge({
  name: 'yoke_runtime_connections',
  help: 'Machines whose runtime is connected to this process.',
  registers,
});
export const approvalWait = new Histogram({
  name: 'yoke_approval_wait_seconds',
  help: 'How long approvals waited until somebody answered.',
  labelNames: ['outcome'] as const,
  buckets: LONG_BUCKETS,
  registers,
});
/** Without the browsers of pages and SSH, which are in this process. */
export const accessDelay = new Histogram({
  name: 'yoke_access_delay_seconds',
  help: 'Terminals and desktops: round trips to the browser and to the machine, and what the machine takes to answer.',
  labelNames: ['part'] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.5, 1, 2.5],
  registers,
});

export function registerMetrics(
  app: FastifyInstance,
  { YOKE_METRICS_TOKEN: token }: Pick<ApiConfig, 'YOKE_METRICS_TOKEN'>,
): void {
  app.addHook('onResponse', (request, reply, done) => {
    // The pattern of the route. What was asked for would be another label for every ID.
    const route = request.routeOptions.url ?? 'none';
    if (!route.endsWith('/events')) {
      const labels = { method: request.method, route, status: String(reply.statusCode) };
      requests.observe(labels, reply.elapsedTime / 1000);
    }
    done();
  });
  app.get('/metrics', async (request, reply) => {
    const { remoteAddress } = request.raw.socket;
    if (!mayReadMetrics(token, { remoteAddress, headers: request.headers })) return reply.code(401).send();
    return reply.type(registry.contentType).send(await registry.metrics());
  });
}
