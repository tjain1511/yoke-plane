import type { StoredSessionEvent } from '@yoke/contracts';
import { Session, SessionEventEnvelope } from '@yoke/contracts';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readMigrations } from './migrate.ts';
import {
  answerApproval,
  appendEvent,
  appendMessage,
  consumeRuntimeToken,
  createApproval,
  createMachineGeneration,
  createSession,
  expireOverdueApprovals,
  getCurrentMachine,
  getLastEventSeq,
  getLastTurnSeq,
  getSession,
  getTurn,
  getTurnInput,
  InvalidCursorError,
  listEvents,
  listLiveMachines,
  listMachinesDueForDestroy,
  listMachinesDueForPause,
  listMessages,
  listOverdueApprovals,
  listPendingApprovals,
  listSessions,
  listSilentMachines,
  listTimeline,
  listToolNames,
  listUnfinishedTurns,
  mintRuntimeToken,
  type Page,
  postMessage,
  SESSION_EVENTS_CHANNEL,
  setMachineStatus,
  setReportedModel,
  setTurnStatus,
  touchSession,
  updateMachine,
  updateSession,
} from './repositories/index.ts';
import { type Trx, withTenant } from './tenancy.ts';
import {
  createMigratedDatabase,
  createTestSession,
  loadTenants,
  type MigratedDatabase,
  sessionInput,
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

describe('sessions', () => {
  it('creates a session with its message, turn and job, in contract shape', async () => {
    const { session, first } = await inAcme((trx) =>
      createSession(trx, acme, { ...sessionInput(acme, now), firstMessage: 'fix it' }),
    );
    expect(Session.parse(session)).toEqual(session);
    expect(session).toMatchObject({ ownerUserId: acme.userId, status: 'open', machine: null });
    await inAcme(async (trx) => {
      const turnId = first?.turnId ?? '';
      expect(await getTurnInput(trx, acme, turnId)).toMatchObject({ seq: 1, body: 'fix it', turnId });
      expect(await listUnfinishedTurns(trx, acme, session.id)).toMatchObject([
        { id: turnId, status: 'queued', trigger: 'user' },
      ]);
      const jobs = await trx.selectFrom('jobs').selectAll().where('key', '=', turnId).execute();
      expect(jobs).toMatchObject([{ kind: 'turn.dispatch', payload: { sessionId: session.id, turnId } }]);
    });
  });

  it('writes nothing when a later step fails', async () => {
    const count = async () => {
      const tables = ['sessions', 'messages', 'turns', 'jobs'] as const;
      return Promise.all(
        tables.map((table) =>
          db.owner
            .selectFrom(table)
            .select((eb) => eb.fn.countAll().as('n'))
            .executeTakeFirst(),
        ),
      );
    };
    const before = await count();
    // The job is the last insert, so the rows before it already exist when this fails.
    await sql`alter table jobs add constraint reject_new check (false) not valid`.execute(db.owner);
    try {
      await expect(
        inAcme((trx) => createSession(trx, acme, { ...sessionInput(acme, now), firstMessage: 'x' })),
      ).rejects.toThrow(/reject_new/);
    } finally {
      await sql`alter table jobs drop constraint reject_new`.execute(db.owner);
    }
    expect(await count()).toEqual(before);
  });

  it('lists by activity with a cursor, for the owner or for everyone', async () => {
    const other = await db.owner
      .selectFrom('users')
      .select('id')
      .where('email', '=', 'member@example.test')
      .executeTakeFirstOrThrow();
    const member = { ...acme, userId: other.id, role: 'member' as const };
    const ids: string[] = [];
    // Two share a time, so the cursor has to break the tie.
    for (const at of [later(1), later(2), later(2), later(3)]) {
      const { session } = await inAcme((trx) => createSession(trx, member, sessionInput(acme, at)));
      ids.push(session.id);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query = { owner: 'me' as const, limit: 1, ...(cursor !== null && { cursor }) };
      const page: Page<Session> = await inAcme((trx) => listSessions(trx, member, query));
      seen.push(...page.items.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual(ids.reverse());

    const all = await inAcme((trx) => listSessions(trx, acme, { owner: 'all', limit: 100 }));
    expect(all.items.length).toBeGreaterThan(ids.length);
    await expect(
      inAcme((trx) => listSessions(trx, acme, { owner: 'me', limit: 1, cursor: 'nonsense' })),
    ).rejects.toThrow(InvalidCursorError);
  });

  it('updates the title and status, and moves activity only forwards', async () => {
    const { sessionId } = await createTestSession(db.app, acme, now);
    await inAcme(async (trx) => {
      expect(await updateSession(trx, acme, sessionId, { title: 'New' })).toMatchObject({ title: 'New' });
      expect(await updateSession(trx, acme, sessionId, { status: 'archived' })).toMatchObject({
        title: 'New',
        status: 'archived',
      });
      await touchSession(trx, acme, sessionId, later(60));
      await touchSession(trx, acme, sessionId, later(30));
      expect(await getSession(trx, acme, sessionId)).toMatchObject({
        lastActivityAt: later(60).toISOString(),
        machine: {
          idleDeadlineAt: later(60 + 900).toISOString(),
          lifetimeDeadlineAt: later(604_800).toISOString(),
          willLoseWork: false,
        },
      });
    });
  });
});

it('keeps the choice of a session apart from what each turn was started with', async () => {
  const choice = { model: 'fake-deep', reasoningEffort: 'max', permissionMode: 'plan' } as const;
  const nothing = { model: null, reasoningEffort: null, permissionMode: null };
  await inAcme(async (trx) => {
    const { session, first } = await createSession(trx, acme, {
      ...{ ...sessionInput(acme, now), choice, firstTurn: choice, firstMessage: 'hi' },
    });
    expect(session).toMatchObject(choice);
    const turnId = first?.turnId ?? '';
    expect(await updateSession(trx, acme, session.id, { title: 'New' })).toMatchObject(choice);
    expect(await updateSession(trx, acme, session.id, nothing)).toMatchObject(nothing);
    await setReportedModel(trx, globex, { turnId, model: 'of somebody else' });
    expect(await getTurn(trx, acme, turnId)).toMatchObject({ ...choice, reportedModel: null });
    await setReportedModel(trx, acme, { turnId, model: 'fake-deep-1' });
    expect(await getTurn(trx, acme, turnId)).toMatchObject({ ...choice, reportedModel: 'fake-deep-1' });
    const plain = await postMessage(trx, acme, { sessionId: session.id, body: 'x', now });
    expect(await getTurn(trx, acme, plain.turnId)).toMatchObject({ ...nothing, reportedModel: null });
  });
});

describe('messages and turns', () => {
  it('numbers 20 concurrent messages without gaps', async () => {
    const { sessionId } = await createTestSession(db.app, acme, now);
    await Promise.all(
      range(20).map((n) =>
        inAcme((trx) =>
          appendMessage(trx, acme, { sessionId, role: 'assistant', body: String(n), turnId: null }),
        ),
      ),
    );
    const messages = await inAcme((trx) => listMessages(trx, acme, { sessionId }));
    expect(messages.map(({ seq }) => seq)).toEqual(range(21));
    expect(new Set(messages.map(({ body }) => body)).size).toBe(21);
    const some = await inAcme((trx) => listMessages(trx, acme, { sessionId, afterSeq: 5, limit: 2 }));
    expect(some.map(({ seq }) => seq)).toEqual([6, 7]);
  });

  it('reuses the number of a message that was rolled back', async () => {
    const { sessionId } = await createTestSession(db.app, acme, now);
    await expect(
      inAcme(async (trx) => {
        await postMessage(trx, acme, { sessionId, body: 'lost', now });
        throw new Error('later step');
      }),
    ).rejects.toThrow('later step');
    const { message } = await inAcme((trx) => postMessage(trx, acme, { sessionId, body: 'kept', now }));
    expect(message.seq).toBe(2);
  });

  it('rejects a stale turn transition and records start and end', async () => {
    const { turnId } = await createTestSession(db.app, acme, now);
    const set = (from: 'queued' | 'dispatched', to: 'dispatched' | 'completed', at: Date) =>
      inAcme((trx) => setTurnStatus(trx, acme, { turnId, from, to, now: at, generation: 1 }));
    const results = await Promise.all([
      set('queued', 'dispatched', later(1)),
      set('queued', 'dispatched', later(1)),
    ]);
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, error: 'stale_status' });
    expect((await set('dispatched', 'completed', later(5))).ok).toBe(true);
    expect(await inAcme((trx) => getTurn(trx, acme, turnId))).toMatchObject({
      status: 'completed',
      generation: 1,
      startedAt: later(1),
      endedAt: later(5),
    });
  });
});

describe('events', () => {
  const delta = (turnId: string, text: string): StoredSessionEvent => ({
    v: 1,
    type: 'message.delta',
    turnId,
    text,
  });

  it('names the tools of turns once each, in the order of first use, to their own organization only', async () => {
    const { sessionId, turnId } = await createTestSession(db.app, acme, now);
    const { turnId: other } = await createTestSession(db.app, acme, now);
    await inAcme(async (trx) => {
      await appendEvent(trx, acme, { sessionId, event: delta(turnId, 'text') });
      for (const [index, tool] of ['write', 'read', 'write'].entries()) {
        const callId = `c${String(index)}`;
        const call = { callId, connector: 'files', tool, arguments: { path: 'secret' } };
        await appendEvent(trx, acme, {
          sessionId,
          event: { v: 1, type: 'tool.requested', turnId, ...call },
          source: { turnId, turnSeq: index + 1 },
        });
      }
    });
    const names = new Map([[turnId, ['files/write', 'files/read']]]);
    expect(await inAcme((trx) => listToolNames(trx, acme, [turnId, other, turnId]))).toEqual(names);
    expect(await inAcme((trx) => listToolNames(trx, acme, [other]))).toEqual(new Map());
    expect(await inAcme((trx) => listToolNames(trx, acme, []))).toEqual(new Map());
    expect(await withTenant(db.app, globex, (trx) => listToolNames(trx, globex, [turnId]))).toEqual(
      new Map(),
    );
    // Row-level security alone, with the wrong organization in the query.
    expect(await withTenant(db.app, globex, (trx) => listToolNames(trx, acme, [turnId]))).toEqual(new Map());
  });

  it('numbers 20 concurrent events without gaps and resumes after a cursor', async () => {
    const { sessionId, turnId } = await createTestSession(db.app, acme, now);
    await Promise.all(
      range(20).map((n) =>
        inAcme((trx) =>
          appendEvent(trx, acme, {
            sessionId,
            event: delta(turnId, String(n)),
            source: { turnId, turnSeq: n },
          }),
        ),
      ),
    );
    await inAcme(async (trx) => {
      const events = await listEvents(trx, acme, { sessionId, afterSeq: 0 });
      expect(events.map(({ seq }) => seq)).toEqual(range(20));
      for (const event of events) expect(SessionEventEnvelope.parse(event)).toEqual(event);
      const rest = await listEvents(trx, acme, { sessionId, afterSeq: 17 });
      expect(rest).toEqual(events.slice(17));
      expect(await getLastEventSeq(trx, acme, sessionId)).toBe(20);
      expect(await getLastTurnSeq(trx, acme, turnId)).toBe(20);
    });
  });

  it('stores a repeated runtime event once, also when repeats race', async () => {
    const { sessionId, turnId } = await createTestSession(db.app, acme, now);
    const results = await Promise.all(
      range(5).map(() =>
        inAcme((trx) =>
          appendEvent(trx, acme, {
            sessionId,
            event: delta(turnId, 'a\0b'),
            source: { turnId, turnSeq: 1 },
          }),
        ),
      ),
    );
    expect(results.filter(({ created }) => created)).toHaveLength(1);
    expect(new Set(results.map(({ envelope }) => JSON.stringify(envelope))).size).toBe(1);
    const next = await inAcme((trx) => appendEvent(trx, acme, { sessionId, event: delta(turnId, 'c') }));
    expect(next.envelope.seq).toBe(2);
  });

  it('pages through the folded timeline without splitting streamed text', async () => {
    const { sessionId, turnId } = await createTestSession(db.app, acme, now);
    // More pieces than are read at once.
    const pieces = range(1_200).map((n) => `${String(n)} `);
    const started: StoredSessionEvent = { v: 1, type: 'turn.started', turnId };
    await inAcme(async (trx) => {
      const events = [started, delta(turnId, 'a'), delta(turnId, 'b'), started, started];
      for (const event of [...events, ...pieces.map((text) => delta(turnId, text)), started]) {
        await appendEvent(trx, acme, { sessionId, event });
      }
    });
    const read = (limit: number, beforeSeq?: number) =>
      inAcme(async (trx) => {
        const { items, hasMore } = await listTimeline(trx, acme, { sessionId, limit, beforeSeq });
        const shown = items.map(({ seq, event }) => [
          seq,
          event.type === 'message.delta' ? event.text : event.type,
        ]);
        return { shown, hasMore };
      });
    const text = pieces.join('');
    expect(await read(2)).toEqual({
      shown: [
        [6, text],
        [1_206, 'turn.started'],
      ],
      hasMore: true,
    });
    expect(await read(3, 6)).toEqual({
      shown: [
        [2, 'ab'],
        [4, 'turn.started'],
        [5, 'turn.started'],
      ],
      hasMore: true,
    });
    expect(await read(3, 2)).toEqual({ shown: [[1, 'turn.started']], hasMore: false });
    expect(await read(6)).toMatchObject({ hasMore: false });
    expect((await read(100)).shown).toHaveLength(6);
  });

  it('notifies with IDs only, after the commit', async () => {
    const { sessionId, turnId } = await createTestSession(db.app, acme, now);
    const client = new pg.Client({ connectionString: db.appUrl });
    await client.connect();
    try {
      const payloads: (string | undefined)[] = [];
      client.on('notification', ({ payload }) => payloads.push(payload));
      await client.query(`listen ${SESSION_EVENTS_CHANNEL}`);
      await inAcme((trx) => appendEvent(trx, acme, { sessionId, event: delta(turnId, 'x') }));
      await expect
        .poll(() => payloads.filter((payload) => payload?.startsWith(sessionId)))
        .toEqual([`${sessionId}:1`]);
    } finally {
      await client.end();
    }
  });
});

describe('machines', () => {
  it('lets one of two concurrent calls create the live machine', async () => {
    const { session } = await inAcme((trx) => createSession(trx, acme, sessionInput(acme, now)));
    const create = () =>
      inAcme((trx) =>
        createMachineGeneration(trx, acme, {
          sessionId: session.id,
          profileVersionId: acme.profileVersionId,
          now,
        }),
      );
    const results = await Promise.all([create(), create()]);
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, error: 'live_machine_exists' });

    // The index itself, without the repository's lock.
    const machine = await inAcme((trx) => getCurrentMachine(trx, acme, session.id));
    const copy = sql`
      insert into session_vms select (jsonb_populate_record(vm, ${JSON.stringify({
        id: crypto.randomUUID(),
        generation: 2,
        machine_key: 'other',
      })}::jsonb)).* from session_vms vm where id = ${machine?.id ?? ''}`;
    await expect(copy.execute(db.owner)).rejects.toThrow(/session_vms_one_live/);
  });

  it('creates the next generation once the last machine is destroyed', async () => {
    const { sessionId, machine } = await createTestSession(db.app, acme, now);
    expect(machine).toMatchObject({ generation: 1, machineKey: `${sessionId}:1`, status: 'requested' });
    await inAcme(async (trx) => {
      const machineId = machine.id;
      const ending = await setMachineStatus(trx, acme, {
        machineId,
        from: 'requested',
        to: 'destroying',
        now,
      });
      expect(ending.ok).toBe(true);
      const stale = await setMachineStatus(trx, acme, {
        machineId,
        from: 'requested',
        to: 'provisioning',
        now,
      });
      expect(stale).toEqual({ ok: false, error: 'stale_status' });
      const gone = await setMachineStatus(trx, acme, { machineId, from: 'destroying', to: 'destroyed', now });
      expect(gone).toMatchObject({ ok: true, value: { destroyedAt: now } });
      const next = await createMachineGeneration(trx, acme, {
        sessionId,
        profileVersionId: acme.profileVersionId,
        now,
      });
      expect(next).toMatchObject({ ok: true, value: { generation: 2 } });
    });
  });

  it('lets a session have another beside one that it gave up, and only then', async () => {
    const { sessionId, machine } = await createTestSession(db.app, acme, now);
    const next = () =>
      inAcme((trx) =>
        createMachineGeneration(trx, acme, { sessionId, profileVersionId: acme.profileVersionId, now }),
      );
    const giveUp = () => inAcme((trx) => updateMachine(trx, acme, machine.id, { supersededAt: now }));
    // Its session still counts on it.
    await expect(giveUp()).rejects.toThrow(/check constraint/);
    const change = { machineId: machine.id, from: 'requested', to: 'destroying', now } as const;
    await inAcme((trx) => setMachineStatus(trx, acme, change));
    expect(await next()).toEqual({ ok: false, error: 'live_machine_exists' });
    expect(await giveUp()).toMatchObject({ status: 'destroying', supersededAt: now });
    expect(await next()).toMatchObject({ ok: true, value: { generation: 2, supersededAt: null } });
    expect(await next()).toEqual({ ok: false, error: 'live_machine_exists' });
  });

  it('finds machines of every tenant whose clocks ran out', async () => {
    const run = async (tenant: TestTenant) => {
      const { machine } = await createTestSession(db.app, tenant, now);
      await db.owner
        .updateTable('session_vms')
        .set({ status: 'running' })
        .where('id', '=', machine.id)
        .execute();
      return machine.id;
    };
    const [a, b] = [await run(acme), await run(globex)];
    const pick = (refs: { id: string; organizationId: string }[]) =>
      refs.filter(({ id }) => id === a || id === b).map(({ organizationId }) => organizationId);
    const both = [acme.organizationId, globex.organizationId];

    expect(pick(await listMachinesDueForPause(db.app, { now: later(899) }))).toEqual([]);
    expect(pick(await listMachinesDueForPause(db.app, { now: later(900) })).sort()).toEqual(both.sort());
    await inAcme((trx) =>
      updateMachine(trx, acme, a, { working: true, providerRef: { pid: 7 }, harnessSessionRef: 'h' }),
    );
    expect(pick(await listMachinesDueForPause(db.app, { now: later(900) }))).toEqual([globex.organizationId]);

    expect(pick(await listMachinesDueForDestroy(db.app, { now: later(604_799) }))).toEqual([]);
    expect(pick(await listMachinesDueForDestroy(db.app, { now: later(604_800) }))).toHaveLength(2);

    await inAcme((trx) => updateMachine(trx, acme, a, { lastHeartbeatAt: later(30) }));
    expect(pick(await listSilentMachines(db.app, { since: later(-1) }))).toEqual([]);
    expect(pick(await listSilentMachines(db.app, { since: later(29) }))).toEqual([globex.organizationId]);
    expect(pick(await listSilentMachines(db.app, { since: later(30) }))).toHaveLength(2);

    const live = await listLiveMachines(db.app);
    expect(pick(live)).toHaveLength(2);
    const paged = await listLiveMachines(db.app, { after: live[0]?.id ?? null, limit: 1 });
    expect(paged).toEqual(live.slice(1, 2));
  });
});

describe('runtime tokens', () => {
  it('are stored hashed, expire, and work only for a live machine', async () => {
    const { sessionId, machine } = await createTestSession(db.app, acme, now);
    const mint = () =>
      inAcme((trx) => mintRuntimeToken(trx, acme, { machineId: machine.id, expiresAt: later(60) }));

    const token = await mint();
    const stored = await db.owner.selectFrom('runtime_tokens').select('token_hash').execute();
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(await consumeRuntimeToken(db.app, { token, now })).toMatchObject({
      organizationId: acme.organizationId,
      sessionId,
      generation: 1,
      machineId: machine.id,
    });

    const expired = await mint();
    expect(await consumeRuntimeToken(db.app, { token: expired, now: later(60) })).toBeUndefined();
    expect(await consumeRuntimeToken(db.app, { token: 'unknown', now })).toBeUndefined();

    const late = await mint();
    await inAcme((trx) =>
      setMachineStatus(trx, acme, { machineId: machine.id, from: 'requested', to: 'destroying', now }),
    );
    expect(await consumeRuntimeToken(db.app, { token: late, now })).toBeUndefined();
  });

  it('work until a successor is presented, which locks out every other holder', async () => {
    const { machine } = await createTestSession(db.app, acme, now);
    const other = await createTestSession(db.app, acme, now);
    const mint = (machineId = machine.id) =>
      inAcme((trx) => mintRuntimeToken(trx, acme, { machineId, expiresAt: later(60) }));
    /** A handshake as the api does it: the next token, or undefined when refused. */
    const connect = (token: string) =>
      inAcme(async (trx) => {
        const consumed = await consumeRuntimeToken(trx, { token, now });
        if (!consumed) return undefined;
        const { machineId, tokenId } = consumed;
        return mintRuntimeToken(trx, acme, { machineId, expiresAt: later(60), replaces: tokenId });
      });
    const otherToken = await mint(other.machine.id);
    const first = await mint();
    // Three welcomes that may all have been lost, two of them at the same time.
    const [second, twin] = await Promise.all([connect(first), connect(first)]);
    const third = await connect(first);
    if (!second || !twin || !third) throw new Error('refused');

    const next = await connect(second);
    expect(next).toBeDefined();
    for (const revoked of [first, twin, third]) expect(await connect(revoked)).toBeUndefined();
    // Still the predecessor of what was just issued.
    const last = await connect(second);
    expect(await connect(last ?? '')).toBeDefined();
    for (const revoked of [first, second, next ?? '']) expect(await connect(revoked)).toBeUndefined();
    // Another machine is not affected.
    expect(await connect(otherToken)).toBeDefined();
  });
});

describe('approvals', () => {
  it('are asked once, answered once, and expire', async () => {
    const { sessionId, turnId } = await createTestSession(db.app, acme, now);
    const ask = (callId: string) =>
      inAcme((trx) =>
        createApproval(trx, acme, {
          sessionId,
          turnId,
          callId,
          harnessApprovalId: `h-${callId}`,
          source: 'harness',
          connector: 'shell',
          tool: 'run',
          arguments: ['ls', '-l'],
          expiresAt: later(60),
        }),
      );
    const { record, created } = await ask('1');
    expect(created).toBe(true);
    expect(record).toMatchObject({
      harnessApprovalId: 'h-1',
      approval: { callId: '1', arguments: ['ls', '-l'] },
    });
    expect(await ask('1')).toEqual({ record, created: false });

    // An event stored before approvals named their call, as migration 0016 finds it.
    const { callId, ...before } = record.approval;
    const stored = await inAcme((trx) =>
      appendEvent(trx, acme, {
        sessionId,
        event: { v: 1, type: 'approval.required', turnId, approval: before as typeof record.approval },
      }),
    );
    expect(stored.envelope.event).not.toHaveProperty('approval.callId');
    const migrations = await readMigrations(new URL('../migrations', import.meta.url).pathname);
    const backfill = migrations.find(({ version }) => version === '0016_approval_call_ids');
    await sql.raw(backfill?.sql ?? '').execute(db.owner);
    const [migrated] = await inAcme((trx) => listEvents(trx, acme, { sessionId, afterSeq: 0 }));
    expect(migrated?.event).toMatchObject({ approval: { ...before, callId } });

    const answer = (decision: 'allow' | 'deny', at = now) =>
      inAcme((trx) => answerApproval(trx, acme, { approvalId: record.approval.id, decision, now: at }));
    expect(await answer('allow', later(60))).toMatchObject({ changed: false });
    const answers = await Promise.all([answer('allow'), answer('deny')]);
    expect(answers.filter((result) => result?.changed)).toHaveLength(1);
    expect(answers[0]?.record).toEqual(answers[1]?.record);
    expect(answers[0]?.record.answeredBy).toBe(acme.userId);

    const second = await ask('2');
    const id = second.record.approval.id;
    const pending = await inAcme((trx) => listPendingApprovals(trx, acme, sessionId));
    expect(pending.map(({ approval }) => approval.id)).toEqual([id]);
    expect(await listOverdueApprovals(db.app, { now: later(59) })).toEqual([]);
    expect(await listOverdueApprovals(db.app, { now: later(60) })).toEqual([
      { id, organizationId: acme.organizationId, sessionId },
    ]);
    const expired = await inAcme((trx) => expireOverdueApprovals(trx, acme, later(60)));
    expect(expired).toMatchObject([{ approval: { id, status: 'expired', answeredAt: null } }]);
  });
});
