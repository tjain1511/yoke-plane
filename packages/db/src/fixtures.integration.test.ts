import { sql } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createMigratedDatabase, type MigratedDatabase, resetSessions } from './testing.ts';

let db: MigratedDatabase;
beforeAll(async () => {
  db = await createMigratedDatabase();
});
afterAll(() => db.drop());

it('empties the sessions without a deadlock with somebody who still reads them', async () => {
  let attempts = 0;
  const owner = db.owner.withPlugin({
    transformQuery: ({ node }) => {
      if (JSON.stringify(node).includes('lock table')) attempts++;
      return node;
    },
    transformResult: ({ result }) => Promise.resolve(result),
  });
  let reset = Promise.resolve();
  await db.app.transaction().execute(async (trx) => {
    // As an api does that works on a turn: first what belongs to a session, then the session.
    await sql`select from session_vms`.execute(trx);
    reset = resetSessions(owner);
    // It met this transaction, and holds nothing that the next statement needs.
    await expect.poll(() => attempts, { timeout: 10_000 }).toBeGreaterThan(1);
    await sql`select from sessions`.execute(trx);
  });
  await reset;
});
