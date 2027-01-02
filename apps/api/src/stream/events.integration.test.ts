import { once } from 'node:events';
import { connect } from 'node:net';
import { type Activity, page, SessionEventEnvelope, StoredSessionEvent } from '@yoke/contracts';
import { appendEvent, revokeWebSession, withTenant } from '@yoke/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { type Answer, startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { TestEventSource } from '../testing/event-source.ts';

const TimelinePage = page(SessionEventEnvelope);
type TimelinePage = z.infer<typeof TimelinePage>;

let api: TestApi;
let member: TestBrowser;
const open: TestEventSource[] = [];
beforeAll(async () => {
  api = await startTestApi({ timings: { streamHeartbeatMs: 50, streamDrainMs: 300 } });
  member = await api.browser('member@example.test');
});
afterEach(() => {
  for (const source of open.splice(0)) source.close();
});
afterAll(() => api.close());

async function watch(browser: TestBrowser, sessionId: string, after?: number) {
  const source = await TestEventSource.open(browser, sessionId, after);
  open.push(source);
  return source;
}

const append = (sessionId: string, text: string, turnId: string) =>
  withTenant(api.db.app, api.acme, (trx) =>
    appendEvent(trx, api.acme, { sessionId, event: { v: 1, type: 'message.delta', turnId, text } }),
  );

describe('session event stream', () => {
  it('starts with a snapshot and continues with every event in order', async () => {
    const session = await api.createSession(member, { firstMessage: 'first' });
    const source = await watch(member, session.id);
    const snapshot = await source.waitFor('snapshot');
    expect(snapshot).toMatchObject({
      session: { id: session.id },
      messages: [{ body: 'first' }],
      pendingApprovals: [],
      activeTurn: { status: 'queued' },
    });
    const { turnId } = await api.post(member, session.id, 'second');
    await Promise.all(Array.from({ length: 20 }, (_, i) => append(session.id, String(i), turnId)));
    await until(() => source.received.length >= 22, 'all events');
    expect(source.received.map(({ id }) => id)).toEqual(Array.from({ length: 22 }, (_, i) => i + 1));
    expect(source.types.slice(0, 2)).toEqual(['snapshot', 'message.created']);
    await until(() => source.comments > 0, 'a keep-alive');
  });

  it('shows events of every type in the snapshot', async () => {
    const session = await api.createSession(member);
    const { turnId } = await api.post(member, session.id, 'first');
    const [turn, call] = [
      { v: 1, turnId },
      { callId: 'c1', connector: 'github', tool: 'write', arguments: { a: 1 } },
    ] as const;
    const at = new Date().toISOString();
    const approval = {
      ...call,
      id: crypto.randomUUID(),
      turnId,
      source: 'gateway',
      status: 'pending',
      expiresAt: at,
      answeredAt: null,
    } as const;
    const machine = {
      generation: 1,
      status: 'paused',
      createdAt: at,
      lifetimeDeadlineAt: at,
      idleDeadlineAt: null,
      working: false,
      willLoseWork: true,
      failure: null,
    } as const;
    const message = {
      id: crypto.randomUUID(),
      seq: 2,
      role: 'assistant',
      body: 'done',
      turnId,
      createdAt: at,
    } as const;
    const repository = {
      host: 'github',
      fullName: 'acme/web',
      url: 'https://github.com/acme/web',
      accountId: null,
      requestedRef: null,
      branch: null,
      commit: null,
      status: 'cloning',
      problem: null,
    } as const;
    const counts = {
      ...{ files: 1, additions: 1, deletions: 0, uncommitted: 1 },
      ...{ ahead: 0, behind: 0, unpushed: 0 },
    };
    const activity: Activity = {
      ...{ id: 'a', turnId, kind: 'subagent', title: 'Look', detail: null, callId: null, parentId: null },
      ...{ reports: 'progress', stoppable: true, stopping: false, status: 'running', ending: null },
      ...{ exitCode: null, result: null, startedAt: at, endedAt: null },
    };
    const events: StoredSessionEvent[] = [
      { ...turn, type: 'repository.status', change: 'cloning', repository, replaced: false },
      { ...turn, type: 'turn.started', model: 'opus', reasoningEffort: null },
      { ...turn, type: 'turn.model', reportedModel: 'claude-opus-5-6' },
      { ...turn, type: 'turn.limits', limits: { plan: 'plus', windows: [] } },
      { ...turn, type: 'turn.usage', modelUsage: [] },
      {
        ...{ ...turn, type: 'budget.warning', scope: 'project', level: 'warning', percent: 83 },
        resetsAt: at,
      },
      { ...turn, type: 'message.delta', text: 'done' },
      { ...turn, ...call, type: 'tool.requested' },
      { ...turn, type: 'approval.required', approval },
      { ...turn, type: 'approval.resolved', approval: { ...approval, status: 'allowed', answeredAt: at } },
      { ...turn, type: 'tool.completed', callId: 'c1', ok: true, text: 'ok' },
      { ...turn, type: 'skill.used', skill: 'review', callId: 'c1' },
      { ...turn, type: 'command.used', command: 'delivery:ship' },
      {
        ...{ ...turn, type: 'hook.ran', plugin: 'delivery', event: 'SessionStart' },
        ...{ ok: true, exitCode: 0, durationMs: 5, output: 'Hello' },
      },
      {
        ...{ ...turn, type: 'conversation.compacted', trigger: 'auto' },
        ...{ summary: 'In short', tokensBefore: 1000, tokensAfter: null },
      },
      { ...turn, type: 'connector.denied', connector: 'github', tool: null, reason: 'policy' },
      { ...turn, type: 'activity.updated', activity },
      { ...turn, type: 'activity.message', activityId: 'a', text: 'Looking' },
      { ...turn, type: 'activity.output', activityId: 'a', tail: 'line 1' },
      { ...turn, type: 'activity.progress', activityId: 'a', tokens: 1200, model: 'small', at },
      { ...turn, type: 'agent.state', state: 'waiting' },
      {
        ...{ ...turn, type: 'question.asked', callId: 'c2' },
        questions: [{ id: '1', header: null, question: 'Which?', options: [], multiple: false }],
      },
      { ...turn, type: 'turn.hurried' },
      { ...turn, type: 'turn.joined', into: crypto.randomUUID() },
      { ...turn, type: 'message.completed', message },
      { ...turn, type: 'turn.completed', denied: [] },
      { ...turn, type: 'turn.failed', error: 'machine_lost' },
      { ...turn, type: 'turn.interrupted' },
      { v: 1, type: 'machine.status', machine },
      {
        ...{ v: 1, type: 'session.model_changed', model: 'opus', reasoningEffort: 'max' },
        ...{ previous: { model: null, reasoningEffort: null }, reason: 'user' },
      },
      {
        ...{ v: 1, type: 'session.mode_changed', permissionMode: 'plan', previous: null },
        reason: 'user',
      },
      {
        ...{ v: 1, type: 'session.moved', from: { id: crypto.randomUUID(), kind: 'daytona', name: 'a' } },
        to: { id: crypto.randomUUID(), kind: 'aws-ec2', name: 'b' },
      },
      { v: 1, type: 'session.cleared', throughSeq: 1 },
      {
        ...turn,
        type: 'resource.changed',
        resource: { kind: 'skill', id: crypto.randomUUID(), name: 'a' },
        problem: null,
      },
      { ...turn, type: 'servers.changed', servers: [], news: [] },
      { ...turn, type: 'repository.changes', counts },
      { v: 1, type: 'repository.added', repository },
      {
        ...{ v: 1, type: 'repository.progress', turnId: null, repositoryId: crypto.randomUUID() },
        ...{ phase: 'history', percent: 40 },
      },
      { v: 1, type: 'repository.removed', repository, deleteFiles: false },
      { v: 1, type: 'repository.committed', commit: { commit: 'a'.repeat(40), subject: 'x' }, repository },
      { v: 1, type: 'repository.pushed', branch: 'yoke/x', commits: 1, repository },
      { v: 1, type: 'repository.pull_request', before: null, repository },
      {
        ...{ ...turn, type: 'artifact.saved' },
        artifact: {
          ...{ id: crypto.randomUUID(), title: 'Report', path: 'outputs/report.md', bytes: 4 },
          ...{ sha256: 'a'.repeat(64), fileKind: 'markdown', mediaType: 'text/markdown' },
          ...{ createdAt: at, updatedAt: at },
        },
      },
      {
        ...{ v: 1, type: 'ports.changed', listening: [{ port: 5173, process: 'node' }] },
        opened: [{ port: 5173, process: 'node' }],
      },
      {
        ...{ v: 1, type: 'browser.changed', news: 'opened' },
        browser: { held: false, asked: null, opened: { id: crypto.randomUUID(), site: 'example.test', at } },
      },
      { v: 1, type: 'session.updated', session },
    ];
    await withTenant(api.db.app, api.acme, async (trx) => {
      for (const event of events) await appendEvent(trx, api.acme, { sessionId: session.id, event });
    });
    const source = await watch(member, session.id);
    const { timeline, messages } = await source.waitFor('snapshot');
    expect(timeline.slice(1).map(({ event }) => event)).toEqual(events);
    expect(timeline[0]?.event).toMatchObject({ type: 'message.created', message: { body: 'first' } });
    expect(messages.map(({ body }) => body)).toEqual(['first', 'done']);
    expect(new Set(timeline.map(({ event }) => event.type)).size).toBe(StoredSessionEvent.options.length);
  });

  it('continues after a snapshot without a gap or a repeat while others write', async () => {
    const session = await api.createSession(member);
    const { turnId } = await api.post(member, session.id, 'hello');
    const writing = new AbortController();
    const expected: string[] = [];
    const writer = (async () => {
      for (let i = 0; !writing.signal.aborted; i++) {
        await append(session.id, `${String(i)} `, turnId);
        expected.push(`${String(i)} `);
      }
    })();
    const sources: TestEventSource[] = [];
    for (let i = 0; i < 8; i++) {
      const source = await watch(member, session.id);
      await source.waitFor('snapshot');
      sources.push(source);
    }
    writing.abort();
    await writer;
    const last = expected.length + 1;
    for (const source of sources) {
      await until(() => source.received.at(-1)?.id === last, 'the last event');
      const text = source.received.flatMap(({ event }) => {
        const events = event.type === 'snapshot' ? event.timeline.map((item) => item.event) : [event];
        return events.flatMap((each) => (each.type === 'message.delta' ? each.text : []));
      });
      expect(text.join('')).toBe(expected.join(''));
    }
  });

  it('carries the newest events, and the timeline has the ones before', async () => {
    const session = await api.createSession(member);
    const { turnId } = await api.post(member, session.id, 'the beginning');
    await withTenant(api.db.app, api.acme, async (trx) => {
      for (let i = 0; i < 250; i++) {
        const event = { v: 1, type: 'turn.started', turnId } as const;
        await appendEvent(trx, api.acme, { sessionId: session.id, event });
      }
    });
    const source = await watch(member, session.id);
    const { timeline, hasMore, messages } = await source.waitFor('snapshot');
    expect([timeline.length, hasMore, messages]).toEqual([200, true, []]);
    expect(timeline.at(-1)?.seq).toBe(source.received[0]?.id);

    const path = `/api/v1/orgs/acme/sessions/${session.id}/timeline`;
    const seen = timeline.map(({ seq }) => seq);
    for (let before: string | null = String(seen[0]); before !== null;) {
      const { body }: Answer<TimelinePage> = await member.get<TimelinePage>(
        `${path}?limit=30&before=${before}`,
      );
      expect(TimelinePage.parse(body)).toEqual(body);
      seen.unshift(...body.items.map(({ seq }) => seq));
      before = body.nextCursor;
    }
    expect(seen).toEqual(Array.from({ length: 251 }, (_, i) => i + 1));

    expect((await member.get(`${path}?before=0`)).status).toBe(400);
    expect((await member.get(`${path}?limit=201`)).status).toBe(400);
    const [viewer, admin] = [
      await api.browser('viewer@example.test'),
      await api.browser('admin@example.test'),
    ];
    expect((await viewer.get(path)).status).toBe(404);
    expect((await admin.get(path)).status).toBe(200);
    expect((await admin.get(path.replace('acme', 'globex'))).status).toBe(404);
  });

  it('resumes after Last-Event-ID with exactly the missing events and no snapshot', async () => {
    const session = await api.createSession(member);
    const { turnId } = await api.post(member, session.id, 'hello');
    const first = await watch(member, session.id);
    await first.waitFor('snapshot');
    await append(session.id, 'seen', turnId);
    await first.waitFor('message.delta');
    const lastSeen = first.received.at(-1)?.id;
    first.close();
    // More than one batch.
    for (let i = 0; i < 450; i++) await append(session.id, String(i), turnId);

    const second = await watch(member, session.id, lastSeen);
    await until(() => second.received.length >= 450, 'the missing events');
    expect(second.received.map(({ id }) => id)).toEqual(
      Array.from({ length: 450 }, (_, i) => (lastSeen ?? 0) + 1 + i),
    );
    expect(second.types).not.toContain('snapshot');
  });

  it('is refused to others and to nonsense cursors', async () => {
    const admin = await api.browser('admin@example.test');
    const viewer = await api.browser('viewer@example.test');
    const session = await api.createSession(admin);
    const path = `/api/v1/orgs/acme/sessions/${session.id}/events`;
    expect((await member.get(path)).status).toBe(404);
    expect((await viewer.get(path)).status).toBe(404);
    expect((await admin.call('GET', path, undefined, { 'last-event-id': 'x' })).status).toBe(400);
  });

  it('closes once the reader may no longer see the session', async () => {
    const admin = await api.browser('admin@example.test');
    const session = await api.createSession(member);
    const { turnId } = await api.post(member, session.id, 'hello');
    const [asAdmin, asOwner] = [await watch(admin, session.id), await watch(member, session.id)];
    await Promise.all([asAdmin.waitFor('snapshot'), asOwner.waitFor('snapshot')]);

    const setRole = (role: 'admin' | 'member') =>
      api.db.owner
        .updateTable('memberships')
        .set({ role })
        .where('user_id', '=', api.acme.userId)
        .where('organization_id', '=', api.acme.organizationId)
        .execute();
    await setRole('member');
    try {
      await append(session.id, 'secret', turnId);
      await until(() => asAdmin.ended, 'the stream to close');
      expect(asAdmin.types).toEqual(['snapshot']);
      await asOwner.waitFor('message.delta');
    } finally {
      await setRole('admin');
    }

    // Signing out ends the streams of that browser too.
    const { id } = await api.db.owner
      .selectFrom('web_sessions')
      .innerJoin('sessions', 'sessions.owner_user_id', 'web_sessions.user_id')
      .select('web_sessions.id')
      .where('sessions.id', '=', session.id)
      .executeTakeFirstOrThrow();
    await revokeWebSession(api.db.app, { webSessionId: id, now: api.clock.now() });
    await append(session.id, 'more', turnId);
    await until(() => asOwner.ended, 'the stream to close');
    member = await api.browser('member@example.test');
  });

  it('drops a client that stops reading', async () => {
    const session = await api.createSession(member);
    const { turnId } = await api.post(member, session.id, 'hello');
    const { hostname, port } = new URL(api.url);
    const socket = connect(Number(port), hostname);
    let closed = false;
    socket.on('close', () => {
      closed = true;
    });
    socket.on('error', () => undefined);
    socket.write(
      `GET /api/v1/orgs/acme/sessions/${session.id}/events HTTP/1.1\r\nHost: x\r\nCookie: ${member.cookie}\r\n\r\n`,
    );
    await new Promise((resolve) => socket.once('data', resolve));
    socket.pause();
    for (let i = 0; i < 30; i++) await append(session.id, 'x'.repeat(1_000_000), turnId);
    await until(() => api.logs.some((line) => line.includes('does not keep up')), 'the client to be dropped');
    socket.resume();
    await until(() => closed, 'the socket to close');
  });
});

it('finds events by polling when a notification is missed', async () => {
  const polling = await startTestApi({ timings: { pollMs: 100 } });
  try {
    const browser = await polling.browser('member@example.test');
    const session = await polling.createSession(browser);
    const source = await TestEventSource.open(browser, session.id);
    await source.waitFor('snapshot');
    // Written without a notification.
    await polling.db.owner
      .insertInto('events')
      .values({
        id: crypto.randomUUID(),
        organization_id: polling.acme.organizationId,
        session_id: session.id,
        seq: 1,
        type: 'connector.denied',
        payload: JSON.stringify({
          v: 1,
          type: 'connector.denied',
          turnId: null,
          connector: 'x',
          tool: null,
          reason: 'y',
        }),
      })
      .execute();
    await source.waitFor('connector.denied');
    source.close();
  } finally {
    await polling.close();
  }
});

it('shuts down although streams and unused connections are open', async () => {
  const stopping = await startTestApi();
  const browser = await stopping.browser('member@example.test');
  const session = await stopping.createSession(browser);
  const source = await TestEventSource.open(browser, session.id);
  await source.waitFor('snapshot');
  const { hostname, port } = new URL(stopping.url);
  const unused = connect(Number(port), hostname);
  await once(unused, 'connect');
  const closed = once(unused, 'close');
  await stopping.close();
  await until(() => source.ended, 'the stream to end');
  await closed;
});
