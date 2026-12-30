import { once } from 'node:events';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startListener } from './listener.ts';
import {
  announceRuntimeConnection,
  describeRuntimeToken,
  RUNTIME_CONNECTIONS_CHANNEL,
} from './repositories/runtime-control.ts';
import { withTenant } from './tenancy.ts';
import { createMigratedDatabase, type MigratedDatabase } from './testing.ts';

let db: MigratedDatabase;
beforeAll(async () => {
  db = await createMigratedDatabase();
});
afterAll(() => db.drop());

it('listens again after its connection was cut', async () => {
  const seen = new EventTarget();
  const payloads: string[] = [];
  let connections = 0;
  let errors = 0;
  const listener = startListener({
    connectionString: db.appUrl,
    applicationName: 'listener-test',
    channels: {
      test_channel: (payload) => {
        payloads.push(payload);
        seen.dispatchEvent(new Event('payload'));
      },
    },
    onConnected: () => {
      connections++;
      seen.dispatchEvent(new Event('connected'));
    },
    onError: () => {
      errors++;
    },
    retryMs: 10,
  });
  try {
    await listener.ready;
    const reconnected = once(seen, 'connected');
    await sql`select pg_terminate_backend(pid) from pg_stat_activity
      where application_name = 'listener-test' and datname = current_database()`.execute(db.owner);
    await reconnected;
    const received = once(seen, 'payload');
    await sql`select pg_notify('test_channel', 'hello')`.execute(db.owner);
    await received;
    expect({ payloads, connections, errors }).toEqual({ payloads: ['hello'], connections: 2, errors: 1 });
  } finally {
    await listener.close();
  }
});

it('orders the connections of a machine', async () => {
  const tenant = { organizationId: crypto.randomUUID() };
  const announce = () => withTenant(db.app, tenant, (trx) => announceRuntimeConnection(trx, 'machine'));
  const first = await announce();
  expect(await announce()).toBeGreaterThan(first);
  expect(RUNTIME_CONNECTIONS_CHANNEL).toBe('runtime_connections');
});

it('knows nothing about a token that was never issued', async () => {
  expect(await describeRuntimeToken(db.app, 'synthetic-unknown')).toBeUndefined();
});
