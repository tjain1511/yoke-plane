import { createServer, type Server } from 'node:http';
import { mayReadMetrics } from '@yoke/config/metrics';
import { healthResponse } from '@yoke/contracts';
import type { LoopHealth } from './loop.ts';
import { metricsType } from './metrics.ts';

/** A machine of the local provider, as it is found on this worker's disk. */
export interface LocalMachine {
  machineKey: string;
  state: string;
}

/**
 * Serves GET /healthz: one check per loop, and when each last succeeded. With `localMachines`, which
 * is for development only, also GET /debug/machines, so that a test can see that nothing was left.
 */
export function createHealthServer(
  loops: () => Record<string, LoopHealth>,
  {
    localMachines,
    metrics,
  }: {
    localMachines?: (() => Promise<LocalMachine[]>) | undefined;
    /** Serves GET /metrics, to whoever may read them. */
    metrics?: { token: string | undefined; read: () => Promise<string> };
  } = {},
): Server {
  return createServer((request, response) => {
    if (metrics && request.method === 'GET' && request.url === '/metrics') {
      const { remoteAddress } = request.socket;
      if (!mayReadMetrics(metrics.token, { remoteAddress, headers: request.headers })) {
        response.writeHead(401).end();
        return;
      }
      metrics.read().then(
        (text) => response.writeHead(200, { 'content-type': metricsType }).end(text),
        () => response.writeHead(500).end(),
      );
      return;
    }
    if (localMachines && request.method === 'GET' && request.url === '/debug/machines') {
      localMachines().then(
        (items) => {
          response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ items }));
        },
        () => {
          response.writeHead(500).end();
        },
      );
      return;
    }
    if (request.method !== 'GET' || request.url !== '/healthz') {
      response.writeHead(404).end();
      return;
    }
    const health = Object.entries(loops());
    const body = {
      ...healthResponse('worker', Object.fromEntries(health.map(([name, { ok }]) => [name, ok]))),
      lastSuccessAt: Object.fromEntries(health.map(([name, { lastSuccessAt }]) => [name, lastSuccessAt])),
    };
    response.writeHead(body.status === 'ok' ? 200 : 503, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  });
}
