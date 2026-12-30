import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';

export interface Migration {
  version: string;
  sql: string;
  checksum: string;
}

export type AppliedMigration = Pick<Migration, 'version' | 'checksum'>;

const FILE_NAME = /^\d{4}_[a-z0-9_]+\.sql$/;
// Arbitrary constant. Every runner takes the same lock, so concurrent runs queue up.
const LOCK_KEY = 7_205_917;

export async function readMigrations(directory: string): Promise<Migration[]> {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  const numbers = new Set<string>();
  for (const name of names) {
    if (!FILE_NAME.test(name)) throw new Error(`migration ${name} must be named NNNN_lower_case.sql`);
    const number = name.slice(0, 4);
    if (numbers.has(number)) throw new Error(`migration number ${number} is used twice`);
    numbers.add(number);
  }
  return Promise.all(
    names.map(async (name) => {
      const text = await readFile(join(directory, name), 'utf8');
      return {
        version: name.replace(/\.sql$/, ''),
        sql: text,
        checksum: createHash('sha256').update(text).digest('hex'),
      };
    }),
  );
}

/** Returns the migrations still to run. Applied files must be an unchanged prefix of those on disk. */
export function pendingMigrations(onDisk: Migration[], applied: AppliedMigration[]): Migration[] {
  applied.forEach((done, index) => {
    const file = onDisk[index];
    if (file?.version !== done.version) {
      throw new Error(`applied migration ${done.version} is missing, or another file was added before it`);
    }
    if (file.checksum !== done.checksum) {
      throw new Error(`migration ${done.version} changed after it was applied; add a new migration instead`);
    }
  });
  return onDisk.slice(applied.length);
}

/** Applies pending migrations in order, each in its own transaction. Returns the versions applied. */
export async function migrate(options: { connectionString: string; directory: string }): Promise<string[]> {
  const migrations = await readMigrations(options.directory);
  const client = new pg.Client({
    connectionString: options.connectionString,
    application_name: 'yoke-migrate',
    connectionTimeoutMillis: 5_000,
  });
  await client.connect();
  try {
    // Session-level lock, released when the connection closes.
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    const pending = pendingMigrations(migrations, await readApplied(client));
    for (const migration of pending) await apply(client, migration);
    return pending.map(({ version }) => version);
  } finally {
    await client.end();
  }
}

async function readApplied(client: pg.Client): Promise<AppliedMigration[]> {
  // The first migration creates the bookkeeping table.
  const table = await client.query<{ found: boolean }>(
    `SELECT to_regclass('schema_migrations') IS NOT NULL AS found`,
  );
  if (!table.rows[0]?.found) return [];
  const applied = await client.query<AppliedMigration>(
    'SELECT version, checksum FROM schema_migrations ORDER BY version COLLATE "C"',
  );
  return applied.rows;
}

async function apply(client: pg.Client, migration: Migration): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query(migration.sql);
    await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [
      migration.version,
      migration.checksum,
    ]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw new Error(`migration ${migration.version} failed`, { cause: error });
  }
}
