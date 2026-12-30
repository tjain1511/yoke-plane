import { healthResponse } from '@yoke/contracts';
import type { FastifyInstance } from 'fastify';

/** `pingDatabase` rejects when the database cannot answer. */
export function registerHealth(app: FastifyInstance, pingDatabase: () => Promise<void>): void {
  // Liveness: the process answers. Must not depend on anything else.
  app.get('/healthz', () => healthResponse('api'));

  // Readiness: the process can serve requests that need its dependencies.
  app.get('/readyz', async (request, reply) => {
    const database = await pingDatabase().then(
      () => true,
      (error: unknown) => {
        request.log.warn({ err: error }, 'database check failed');
        return false;
      },
    );
    return reply.code(database ? 200 : 503).send(healthResponse('api', { database }));
  });
}
