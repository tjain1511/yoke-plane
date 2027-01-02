import type { StoredSessionEvent } from '@yoke/contracts';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  appendEvent,
  appendMessage,
  beginIdempotent,
  completeIdempotent,
  countSessionDeletions,
  getSession,
  hideSession,
  KEPT_OF_SESSION,
  listSessions,
  lockDeletableSession,
  lockSession,
  purgeSession,
  PURGED_WITH_GRANT,
  PURGED_WITH_MACHINE,
  PURGED_WITH_SESSION,
  SessionDeletedError,
  updateSession,
  withTenant,
} from './index.ts';
import {
  createMigratedDatabase,
  dumpOrganization,
  loadTenants,
  type MigratedDatabase,
  populateTenant,
  type TestTenant,
} from './testing.ts';

let db: MigratedDatabase;
let acme: TestTenant;
let globex: TestTenant;
const now = new Date();
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme, globex } = await loadTenants(db.owner));
});
afterAll(() => db.drop());

const inAcme = <T>(work: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, acme, work);
const listed = async (status?: 'open' | 'archived') =>
  (
    await inAcme((trx) => listSessions(trx, acme, { owner: 'all', limit: 100, ...(status && { status }) }))
  ).items.map(({ id }) => id);

describe('what belongs to a session', () => {
  it('is purged with it or kept for a reason, table by table', async () => {
    const { rows } = await sql<{ name: string }>`
      select distinct c.conrelid::regclass::text as name from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      where c.contype = 'f' and not t.relispartition and c.confrelid in (
        'sessions'::regclass, 'session_vms'::regclass, 'turns'::regclass, 'messages'::regclass,
        'access_grants'::regclass, 'session_repositories'::regclass, 'approvals'::regclass)
      union
      select a.attrelid::regclass::text from pg_attribute a join pg_class t on t.oid = a.attrelid
      where a.attname in ('session_id', 'turn_id', 'session_vm_id', 'machine_id') and not a.attisdropped
        and t.relkind in ('r', 'p') and not t.relispartition and t.relnamespace = 'public'::regnamespace`.execute(
      db.owner,
    );
    const dealtWith = new Set<string>([
      ...PURGED_WITH_SESSION,
      ...PURGED_WITH_GRANT,
      ...Object.keys(PURGED_WITH_MACHINE),
      ...Object.keys(KEPT_OF_SESSION),
    ]);
    expect(rows.map(({ name }) => name).filter((name) => !dealtWith.has(name))).toEqual([]);
  });
});

describe('deleting a session', () => {
  it('hides it, then leaves rows without content, and nothing of another organization changes', async () => {
    const sessionId = await populateTenant(db.app, acme, now);
    await populateTenant(db.app, globex, now);
    await inAcme(async (trx) => {
      await updateSession(trx, acme, sessionId, { title: 'Something private' });
      const session = await getSession(trx, acme, sessionId);
      const request = {
        ...{ actor: 'a', key: 'k', requestHash: 'h' },
        expiresAt: new Date(Date.now() + 9e6),
      };
      await beginIdempotent(trx, acme, { ...request, now });
      await completeIdempotent(trx, acme, { ...request, response: { ...session } });
    });
    const others = await dumpOrganization(db.owner, globex.organizationId);
    expect(await listed()).toContain(sessionId);

    await inAcme((trx) => hideSession(trx, acme, { sessionId, status: 'deleting', now }));
    for (const status of [undefined, 'open', 'archived'] as const) {
      expect(await listed(status)).not.toContain(sessionId);
    }
    await inAcme(async (trx) => {
      expect(await getSession(trx, acme, sessionId)).toBeUndefined();
      expect(await lockSession(trx, acme, sessionId)).toBeUndefined();
      expect(await updateSession(trx, acme, sessionId, { title: 'x' })).toBeUndefined();
      expect(await lockDeletableSession(trx, acme, sessionId)).toMatchObject({ status: 'deleting' });
      expect(await lockDeletableSession(trx, globex, sessionId)).toBeUndefined();
      const count = (owner: 'me' | 'all', delayedBefore: Date) =>
        countSessionDeletions(trx, acme, { owner, delayedBefore });
      expect(await count('all', now)).toEqual({ deleting: 1, delayed: 0 });
      expect(await count('me', new Date(now.getTime() + 1))).toEqual({ deleting: 1, delayed: 1 });
    });

    await inAcme((trx) => purgeSession(trx, acme, { sessionId, status: 'deleted', now }));
    const left = await dumpOrganization(db.owner, acme.organizationId);
    const naming = Object.entries(left).filter(([, rows]) => rows.some((row) => row.includes(sessionId)));
    const allowed = new Set([...Object.keys(KEPT_OF_SESSION), 'audit_log', 'idempotency_keys', 'jobs']);
    expect(naming.map(([table]) => table).filter((table) => !allowed.has(table))).toEqual([]);
    for (const table of [...PURGED_WITH_SESSION, ...PURGED_WITH_GRANT, ...Object.keys(PURGED_WITH_MACHINE)]) {
      // An image that was never sent belongs to no session, as does a conversation that never got one.
      if (!['attachments', 'webhook_conversations'].includes(table)) expect(left[table], table).toEqual([]);
    }
    expect(JSON.stringify(left)).not.toContain('Something private');
    expect(left['usage_records']).not.toEqual([]);
    expect(left['session_vms']).toHaveLength(1);
    expect(await dumpOrganization(db.owner, globex.organizationId)).toEqual(others);

    // Something that comes late finds no place to be written to.
    const event: StoredSessionEvent = { v: 1, type: 'ports.changed', listening: [], opened: [] };
    await expect(inAcme((trx) => appendEvent(trx, acme, { sessionId, event }))).rejects.toThrow(
      SessionDeletedError,
    );
    const message = { sessionId, role: 'assistant', body: 'late', turnId: null } as const;
    await expect(inAcme((trx) => appendMessage(trx, acme, message))).rejects.toThrow();
  });
});
