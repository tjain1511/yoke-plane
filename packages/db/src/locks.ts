import { sql } from 'kysely';
import type { Db } from './client.ts';

/**
 * Runs `fn` unless another process is running something under the same name; false means it was
 * skipped. The lock lives in a transaction on its own connection, so it cannot outlast this process.
 * `fn` must use `db`, not that transaction.
 */
export function withAdvisoryLock(db: Db, name: string, fn: () => Promise<void>): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ acquired: boolean }>`
      select pg_try_advisory_xact_lock(hashtextextended(${name}, 0)) as acquired`.execute(trx);
    if (!rows[0]?.acquired) return false;
    await fn();
    return true;
  });
}
