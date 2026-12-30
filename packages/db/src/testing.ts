import { fileURLToPath } from 'node:url';
import { createTestDatabase } from '@yoke/testing';
import pg from 'pg';
import { createDb, type Db } from './client.ts';
import { migrate } from './migrate.ts';

export * from './fixtures.ts';

const directory = fileURLToPath(new URL('../migrations', import.meta.url));

export interface MigratedDatabase {
  /** Connects as the owner, a superuser here, so it bypasses row-level security. For fixtures. */
  owner: Db;
  /** Connects with the rights of yoke_app, as the services do. */
  app: Db;
  /** For code that opens its own connection as yoke_app. */
  appUrl: string;
  drop: () => Promise<void>;
}

/** An empty, migrated database for one integration test file. */
export async function createMigratedDatabase(): Promise<MigratedDatabase> {
  const database = await createTestDatabase();
  await migrate({ connectionString: database.connectionString, directory });
  // Assumes the role instead of logging in as it. A password belongs to the server's role, so
  // setting one here would break a running stack that shares the server.
  const appUrl = new URL(database.connectionString);
  appUrl.searchParams.set('options', '-c role=yoke_app');

  const connect = (connectionString: string) =>
    createDb({ connectionString, applicationName: 'yoke-test', onIdleError: () => undefined });
  const owner = connect(database.connectionString);
  const app = connect(appUrl.href);
  return {
    owner,
    app,
    appUrl: appUrl.href,
    drop: async () => {
      await Promise.all([owner.destroy(), app.destroy()]);
      await database.drop();
    },
  };
}

/** Collects the payloads sent on a NOTIFY channel until `stop`. */
export async function listenForTest(
  connectionString: string,
  channel: string,
): Promise<{ payloads: string[]; stop: () => Promise<void> }> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  const payloads: string[] = [];
  client.on('notification', ({ payload }) => payloads.push(payload ?? ''));
  await client.query(`LISTEN ${client.escapeIdentifier(channel)}`);
  return { payloads, stop: () => client.end() };
}
