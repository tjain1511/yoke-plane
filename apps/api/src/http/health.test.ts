import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerHealth } from './health.ts';

const build = (pingDatabase: () => Promise<void>) => {
  const app = Fastify();
  registerHealth(app, pingDatabase);
  return app;
};

describe('api health', () => {
  it('reports ready when the database answers', async () => {
    const response = await build(() => Promise.resolve()).inject('/readyz');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ service: 'api', status: 'ok', checks: { database: 'ok' } });
  });

  it('stays alive but not ready when the database is down', async () => {
    const app = build(() => Promise.reject(new Error('connection refused')));
    expect((await app.inject('/healthz')).statusCode).toBe(200);

    const ready = await app.inject('/readyz');
    expect(ready.statusCode).toBe(503);
    expect(ready.json()).toEqual({ service: 'api', status: 'unavailable', checks: { database: 'failed' } });
  });
});
