import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import type { Database } from './schema.ts';

export interface DbConfig {
  connectionString: string;
  /** Shown in pg_stat_activity. */
  applicationName: string;
  /** Called when an idle connection drops, for example when PostgreSQL restarts. The pool recovers. */
  onIdleError: (error: Error) => void;
  maxConnections?: number;
}

/** A connection pool or an open transaction. */
export type Db = Kysely<Database>;

// Sequence numbers are bigint, which pg returns as text by default. They stay far below 2^53.
const types = new pg.TypeOverrides();
types.setTypeParser(pg.types.builtins.INT8, Number);

export function createDb(config: DbConfig): Db {
  const pool = new pg.Pool({
    connectionString: config.connectionString,
    application_name: config.applicationName,
    max: config.maxConnections ?? 10,
    connectionTimeoutMillis: 3_000,
    query_timeout: 30_000,
    types,
  });
  pool.on('error', config.onIdleError);
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

/** Resolves when the database answers a query and rejects otherwise. */
export async function pingDb(db: Db): Promise<void> {
  await sql`select 1`.execute(db);
}
