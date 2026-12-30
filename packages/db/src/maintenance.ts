import { sql } from 'kysely';
import type { Db } from './client.ts';

/**
 * Creates the monthly partitions of `events` and `audit_log` for this month and the next ones.
 * Returns the new ones. Run it daily: an insert fails when its month has no partition.
 */
export async function ensurePartitions(db: Db, monthsAhead = 2): Promise<string[]> {
  const { rows } = await sql<{
    name: string;
  }>`select name from ensure_partitions(${monthsAhead}) as name`.execute(db);
  return rows.map(({ name }) => name);
}

/** Lets a role created by the migrations log in. Needs the owner's connection. */
export async function setLoginPassword(db: Db, role: string, password: string): Promise<void> {
  await sql`alter role ${sql.id(role)} login password ${sql.lit(password)}`.execute(db);
}
