import { dropConnectionsAfter } from '@yoke/config';
import { healthResponse, Id } from '@yoke/contracts';
import {
  claimConnectorRefresh,
  CONNECTOR_CHANGES_CHANNEL,
  pingDb,
  RIGHTS_CHANGES_CHANNEL,
  SESSION_EVENTS_CHANNEL,
  startListener,
  WORKSPACE_ANSWERS_CHANNEL,
  WorkspaceAnswers,
} from '@yoke/db';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { z } from 'zod';
import { authenticate, inLogs } from './access.ts';
import { discoverTools } from './catalogue.ts';
import type { Gateway } from './dependencies.ts';
import { McpEndpoint } from './mcp.ts';
import { registerMetrics } from './metrics.ts';
import { Renewals } from './renewal.ts';
import { SessionSignals } from './signals.ts';
import { UpstreamPool } from './upstream/pool.ts';

/** Tool arguments can hold whole files. */
const BODY_LIMIT = 8 * 1024 * 1024;

const SessionParams = z.object({ sessionId: Id });
const SessionQuery = z.object({ token: z.string().min(1).max(200) });

const rpcError = (message: string) => ({ jsonrpc: '2.0', id: null, error: { code: -32001, message } });

export type GatewayDependencies = Pick<Gateway, 'config' | 'db' | 'clock' | 'secrets' | 'timings'> & {
  logger: NonNullable<FastifyServerOptions['logger']>;
  newId: () => string;
};

/** Wires the gateway together. `close()` settles open calls first. */
export function buildServer(deps: GatewayDependencies): FastifyInstance {
  const { config, db, clock, logger, newId, timings } = deps;
  const app = Fastify({ logger, genReqId: newId, bodyLimit: BODY_LIMIT });
  const pool = new UpstreamPool({
    connectTimeoutMs: config.YOKE_CONNECTOR_CONNECT_TIMEOUT_SECONDS * 1000,
    callTimeoutMs: config.YOKE_CONNECTOR_CALL_TIMEOUT_SECONDS * 1000,
    idleMs: config.YOKE_CONNECTOR_IDLE_SECONDS * 1000,
    maxResponseBytes: config.YOKE_CONNECTOR_MAX_RESPONSE_BYTES,
    allowPrivateAddresses: config.YOKE_ALLOW_PRIVATE_CONNECTORS,
  });
  const signals = new SessionSignals();
  const answers = new WorkspaceAnswers();
  const gateway: Gateway = { ...deps, pool, signals, renewals: new Renewals(), answers, log: app.log };
  const endpoint = new McpEndpoint(gateway);

  app.setErrorHandler((error, request, reply) => {
    const status = error instanceof Error && 'statusCode' in error ? error.statusCode : undefined;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return reply.code(status).send(rpcError('the request cannot be read'));
    }
    request.log.error({ err: error }, 'request failed');
    return reply.code(500).send(rpcError('something went wrong'));
  });

  // Liveness: the process answers. Must not depend on anything else.
  app.get('/healthz', () => healthResponse('gateway'));
  app.get('/readyz', async (request, reply) => {
    const database = await pingDb(db).then(
      () => true,
      (error: unknown) => {
        request.log.warn({ err: error }, 'database check failed');
        return false;
      },
    );
    return reply.code(database ? 200 : 503).send(healthResponse('gateway', { database }));
  });

  registerMetrics(app, config);

  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp/v1/sessions/:sessionId',
    handler: async (request, reply) => {
      // Agents are not browsers. A page that got hold of an address must not be able to use it.
      if (request.headers.origin !== undefined) return reply.code(403).send(rpcError('not for browsers'));
      const params = SessionParams.safeParse(request.params);
      const query = SessionQuery.safeParse(request.query);
      const caller =
        params.success && query.success
          ? await authenticate(gateway, { ...params.data, ...query.data })
          : undefined;
      // One answer for every reason, so that nothing can be learnt by trying.
      if (!caller || !query.success) return reply.code(401).send(rpcError('unknown or expired token'));
      const log = request.log.child(inLogs(caller));
      request.log = log;
      reply.log = log;
      reply.hijack();
      const exchange = { request: request.raw, response: reply.raw, body: request.body };
      await endpoint.handle(caller, query.data.token, exchange).catch((error: unknown) => {
        request.log.error({ err: error }, 'MCP request failed');
        reply.raw.destroy();
      });
      return reply;
    },
  });

  // For the api only. The token is its proof, and names what to do.
  app.post('/internal/v1/connector-refreshes', async (request, reply) => {
    const [, token] = /^Bearer (\S{1,200})$/.exec(request.headers.authorization ?? '') ?? [];
    const claim = token && (await claimConnectorRefresh(db, { token, now: clock.now() }));
    if (!claim) return reply.code(401).send(rpcError('unknown or expired token'));
    await discoverTools(gateway, claim);
    return reply.code(204).send();
  });

  // One connection listens for the whole process. Payloads carry IDs only.
  let listener: ReturnType<typeof startListener> | undefined;
  app.addHook('onReady', (done) => {
    listener = startListener({
      connectionString: config.DATABASE_URL,
      applicationName: 'yoke-gateway-listener',
      channels: {
        [SESSION_EVENTS_CHANNEL]: (payload) => {
          signals.notified(payload);
        },
        [WORKSPACE_ANSWERS_CHANNEL]: (payload) => {
          answers.notified(payload);
        },
        [CONNECTOR_CHANGES_CHANNEL]: (organizationId) => {
          endpoint.accessChanged(organizationId);
        },
        [RIGHTS_CHANGES_CHANNEL]: (organizationId) => {
          if (organizationId === '') endpoint.checkAllStreams();
          else endpoint.accessChanged(organizationId);
        },
      },
      onConnected: () => {
        signals.wakeAll();
        endpoint.checkAllStreams();
      },
      onError: (error) => {
        app.log.warn({ err: error }, 'notification listener lost its connection');
      },
    });
    done();
  });
  app.addHook('preClose', async () => {
    await endpoint.close();
    await Promise.all([pool.close(), listener?.close()]);
    app.server.closeIdleConnections();
    // After the open calls were settled, so what remains has nothing to wait for.
    dropConnectionsAfter(app.server, timings.shutdownGraceMs);
  });
  return app;
}
