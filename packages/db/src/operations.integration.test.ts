import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listenForJobs } from './job-listener.ts';
import { ensurePartitions } from './maintenance.ts';
import {
  appendAudit,
  appendEvent,
  beginIdempotent,
  type ClaimedJob,
  claimJobs,
  completeIdempotent,
  completeJob,
  deferJob,
  enqueueJob,
  enqueueSystemJob,
  failJob,
  listAudit,
  listEvents,
  listMachinesByKey,
  listProviderProfileRefs,
  renewJobLease,
} from './repositories/index.ts';
import { type Trx, withTenant } from './tenancy.ts';
import {
  createMigratedDatabase,
  createTestSession,
  loadTenants,
  type MigratedDatabase,
  type TestTenant,
} from './testing.ts';

const now = new Date('2030-01-01T00:00:00.000Z');
const later = (seconds: number) => new Date(now.getTime() + seconds * 1000);
const range = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

let db: MigratedDatabase;
let acme: TestTenant;
let globex: TestTenant;
const inAcme = <T>(fn: (trx: Trx) => Promise<T>) => withTenant(db.app, acme, fn);

beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme, globex } = await loadTenants(db.owner));
});
afterAll(() => db.drop());

describe('jobs', () => {
  beforeEach(() => db.owner.deleteFrom('jobs').execute());

  const enqueue = (key: string, tenant = acme) =>
    withTenant(db.app, tenant, (trx) =>
      enqueueJob(trx, tenant, { kind: 'test.run', key, payload: { key }, runAt: now }),
    );
  const claim = (workerId: string, at = now, limit = 10) =>
    claimJobs(db.app, { workerId, now: at, leaseSeconds: 30, limit });
  const claimOne = async (workerId: string, at = now): Promise<ClaimedJob> => {
    const [job] = await claim(workerId, at, 1);
    if (!job) throw new Error('nothing to claim');
    return job;
  };

  it('are never claimed twice by three concurrent workers', async () => {
    await Promise.all(range(60).map((n) => enqueue(String(n), n % 2 ? acme : globex)));
    const claimed: ClaimedJob[] = [];
    await Promise.all(
      ['w1', 'w2', 'w3'].map(async (worker) => {
        for (let batch = await claim(worker, now, 4); batch.length > 0; batch = await claim(worker, now, 4)) {
          claimed.push(...batch);
        }
      }),
    );
    expect(claimed).toHaveLength(60);
    expect(new Set(claimed.map(({ id }) => id)).size).toBe(60);
    expect(claimed.every(({ attempts }) => attempts === 1)).toBe(true);
    expect(new Set(claimed.map(({ organizationId }) => organizationId)).size).toBe(2);
  });

  it('come back when the lease expires, and the first worker loses its claim', async () => {
    await enqueue('a');
    const first = await claimOne('w1');
    expect(await claim('w2', later(29))).toEqual([]);
    expect(await renewJobLease(db.app, first, later(60))).toBe(true);
    expect(await claim('w2', later(30))).toEqual([]);

    // The same worker ID, so only the attempt tells the claims apart.
    const second = await claimOne('w1', later(60));
    expect(second).toMatchObject({ id: first.id, attempts: 2 });
    expect(await renewJobLease(db.app, first, later(99))).toBe(false);
    expect(await completeJob(db.app, first, later(61))).toBe(false);
    expect(await failJob(db.app, first, { error: 'x', now })).toEqual({ status: 'lease_lost' });
    expect(await completeJob(db.app, second, later(61))).toBe(true);
    expect(await claim('w3', later(9999))).toEqual([]);
  });

  it('have at most one unfinished job per key and organization', async () => {
    const results = await Promise.all(range(5).map(() => enqueue('same')));
    expect(results.filter(({ created }) => created)).toHaveLength(1);
    expect(new Set(results.map(({ job }) => job.id)).size).toBe(1);
    expect((await enqueue('same', globex)).created).toBe(true);

    for (const job of await claim('w1')) await completeJob(db.app, job, now);
    expect((await enqueue('same')).created).toBe(true);
  });

  it('retry later after a failure, then are given up', async () => {
    await enqueue('a');
    const first = await claimOne('w1');
    expect(await failJob(db.app, first, { error: 'boom', now })).toEqual({
      status: 'retry',
      runAt: later(5),
    });
    expect(await claim('w1', later(4))).toEqual([]);
    const second = await claimOne('w1', later(5));
    expect(await failJob(db.app, second, { error: 'boom', now: later(5) })).toEqual({
      status: 'retry',
      runAt: later(15),
    });
    const third = await claimOne('w1', later(15));
    expect(await failJob(db.app, third, { error: 'final', now: later(15), maxAttempts: 3 })).toEqual({
      status: 'gave_up',
    });
    expect(await claim('w1', later(9999))).toEqual([]);
    const row = await db.owner.selectFrom('jobs').selectAll().executeTakeFirstOrThrow();
    expect(row).toMatchObject({ finished_at: later(15), last_error: 'final', attempts: 3 });
  });

  it('can belong to the platform, and are then hidden from tenants', async () => {
    const add = () =>
      enqueueSystemJob(db.app, { kind: 'partition.ensure', key: 'daily', payload: {}, runAt: now });
    expect((await add()).created).toBe(true);
    expect((await add()).created).toBe(false);
    expect(await inAcme((trx) => trx.selectFrom('jobs').select('id').execute())).toEqual([]);
    expect(await claim('w1')).toMatchObject([{ organizationId: null, kind: 'partition.ensure' }]);
  });
});

describe('idempotency keys', () => {
  const begin = (trx: Trx, key: string, requestHash = 'h1', at = now) =>
    beginIdempotent(trx, acme, { actor: 'user:1', key, requestHash, now: at, ttlSeconds: 60 });
  const run = (key: string, requestHash = 'h1', at = now) =>
    inAcme(async (trx) => {
      const outcome = await begin(trx, key, requestHash, at);
      if (outcome.status === 'new') {
        await completeIdempotent(trx, acme, {
          actor: 'user:1',
          key,
          response: { status: 201, at: at.getTime() },
        });
      }
      return outcome;
    });

  it('replay the same request, reject another, and can be reused after they expire', async () => {
    expect(await run('a')).toEqual({ status: 'new' });
    const response = { status: 201, at: now.getTime() };
    expect(await run('a')).toEqual({ status: 'replay', response });
    expect(await run('a', 'h2')).toEqual({ status: 'conflict' });
    expect(await run('a', 'h2', later(60))).toEqual({ status: 'new' });
  });

  it('let one of many concurrent requests do the work', async () => {
    const outcomes = await Promise.all(range(8).map(() => run('b')));
    expect(outcomes.filter(({ status }) => status === 'new')).toHaveLength(1);
    expect(outcomes.filter(({ status }) => status === 'replay')).toHaveLength(7);
  });

  it('are free again after a rollback, and in progress after a commit without a response', async () => {
    await expect(
      inAcme(async (trx) => {
        await begin(trx, 'c');
        throw new Error('work failed');
      }),
    ).rejects.toThrow('work failed');
    expect(await inAcme((trx) => begin(trx, 'c'))).toEqual({ status: 'new' });
    expect(await inAcme((trx) => begin(trx, 'c'))).toEqual({ status: 'in_progress' });
  });
});

describe('audit log', () => {
  const entry = {
    actorUserId: null,
    actorKind: 'system',
    targetType: 'machine',
    targetId: 'm1',
    outcome: 'ok',
    detail: { reason: 'idle' },
  } as const;
  const at = new Date();

  it('is listed newest first with a cursor', async () => {
    for (const n of range(5)) {
      await inAcme((trx) => appendAudit(trx, acme, { ...entry, at, action: `action.${String(n)}` }));
      // IDs from the same millisecond have no order.
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    const first = await inAcme((trx) => listAudit(trx, acme, { limit: 3 }));
    expect(first.items.map(({ action }) => action)).toEqual(['action.5', 'action.4', 'action.3']);
    const rest = await inAcme((trx) => listAudit(trx, acme, { limit: 3, cursor: first.nextCursor ?? '' }));
    expect(rest.items.map(({ action }) => action)).toEqual(['action.2', 'action.1']);
    expect(rest.nextCursor).toBeNull();
  });

  it.each(['update audit_log set action = $$x$$', 'delete from audit_log', 'truncate audit_log'])(
    'refuses "%s" from the app role',
    async (statement) => {
      await expect(inAcme((trx) => sql.raw(statement).execute(trx))).rejects.toThrow(/permission denied/);
    },
  );
});

describe('partitions', () => {
  it('exist for this month and the next two, and are extended by the app role', async () => {
    const list = async () => {
      const { rows } = await sql<{ name: string }>`
        select inhrelid::regclass::text as name from pg_inherits
        where inhparent in ('events'::regclass, 'audit_log'::regclass)`.execute(db.owner);
      return rows.map(({ name }) => name);
    };
    expect(await list()).toHaveLength(6);
    expect(await ensurePartitions(db.app)).toEqual([]);
    const created = await Promise.all([ensurePartitions(db.app, 4), ensurePartitions(db.app, 4)]);
    expect(created.flat()).toHaveLength(4);
    expect(await list()).toHaveLength(10);
    await expect(ensurePartitions(db.app, 100)).rejects.toThrow(/between 0 and 12/);
  });

  it('keep event numbers and idempotency across a month boundary', async () => {
    const { sessionId, turnId } = await createTestSession(db.app, acme, now);
    const append = (turnSeq: number) =>
      inAcme((trx) =>
        appendEvent(trx, acme, {
          sessionId,
          event: { v: 1, type: 'turn.started', turnId },
          source: { turnId, turnSeq },
        }),
      );
    await append(1);
    // Moves the event to next month's partition.
    await sql`update events set created_at = created_at + interval '1 month' where session_id = ${sessionId}`.execute(
      db.owner,
    );
    expect(await append(1)).toMatchObject({ created: false, envelope: { seq: 1 } });
    expect(await append(2)).toMatchObject({ created: true, envelope: { seq: 2 } });
    const events = await inAcme((trx) => listEvents(trx, acme, { sessionId, afterSeq: 0 }));
    expect(events.map(({ seq }) => seq)).toEqual([1, 2]);
  });
});

describe('what the controller adds', () => {
  beforeEach(() => db.owner.deleteFrom('jobs').execute());

  it('hands a waiting job back without counting the attempt', async () => {
    await inAcme((trx) => enqueueJob(trx, acme, { kind: 'test.run', key: 'w', payload: {}, runAt: now }));
    const claim = (at: Date) => claimJobs(db.app, { workerId: 'w1', now: at, leaseSeconds: 30, limit: 1 });
    const [first] = await claim(now);
    if (!first) throw new Error('nothing to claim');
    expect(await deferJob(db.app, first, { reason: 'waiting', runAt: later(10) })).toBe(true);
    expect(await deferJob(db.app, first, { reason: 'waiting', runAt: later(10) })).toBe(false);
    expect(await claim(later(9))).toEqual([]);
    expect(await claim(later(10))).toMatchObject([{ id: first.id, attempts: 1 }]);
  });

  it('finds machines by key and lists profiles across tenants', async () => {
    const { machine } = await createTestSession(db.app, globex, now);
    const found = await listMachinesByKey(db.app, [machine.machineKey, 'unknown']);
    expect(found).toMatchObject([{ id: machine.id, organizationId: globex.organizationId }]);
    expect(await listMachinesByKey(db.app, [])).toEqual([]);

    const profiles = await listProviderProfileRefs(db.app);
    expect(profiles.map(({ id }) => id).sort()).toEqual([acme.profileId, globex.profileId].sort());
    const [first] = profiles;
    expect(await listProviderProfileRefs(db.app, { after: first?.id ?? null })).toEqual(profiles.slice(1));
  });

  it('listens for jobs again after the connection drops', async () => {
    let heard = 0;
    const stop = listenForJobs({
      connectionString: db.appUrl,
      applicationName: 'yoke-test-listener',
      onJob: () => heard++,
      onError: () => undefined,
      retryMs: 10,
    });
    try {
      await expect.poll(() => heard).toBe(1);
      await sql`select pg_terminate_backend(pid) from pg_stat_activity
        where application_name = 'yoke-test-listener'`.execute(db.owner);
      await expect.poll(() => heard).toBe(2);
      await inAcme((trx) => enqueueJob(trx, acme, { kind: 'test.run', key: 'n', payload: {}, runAt: now }));
      await expect.poll(() => heard).toBe(3);
    } finally {
      await stop();
    }
  });
});
