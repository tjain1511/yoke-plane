import { createHash, randomUUID } from 'node:crypto';
import type { Activity, Approval, HarnessEvent, Message, PermissionMode, TurnView } from '@yoke/contracts';
import { foldEvents, TurnStart } from '@yoke/contracts';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { TestEventSource } from '../testing/event-source.ts';
import {
  bootMachine,
  currentMachine,
  mintToken,
  moveMachine,
  notifyMachine,
  RawRuntime,
  startRuntime,
} from '../testing/runtime.ts';

const SECRET = 'synthetic-turn-secret-7f3a9c';

let api: TestApi;
let member: TestBrowser;
const cleanups: (() => unknown)[] = [];
beforeAll(async () => {
  api = await startTestApi({ env: { YOKE_DEV_TURN_ENV: JSON.stringify({ API_KEY: SECRET }) } });
  member = await api.browser('member@example.test');
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(() => api.close());

const path = (sessionId: string, rest: string) => `/api/v1/orgs/acme/sessions/${sessionId}/${rest}`;

const turnRow = (turnId: string) =>
  api.db.owner.selectFrom('turns').selectAll().where('id', '=', turnId).executeTakeFirstOrThrow();
const turnStatus = (turnId: string, status: string) =>
  until(async () => (await turnRow(turnId)).status === status, `turn to be ${status}`);
const eventTypes = async (turnId: string) =>
  (
    await api.db.owner
      .selectFrom('events')
      .select('type')
      .where('turn_id', '=', turnId)
      .orderBy('seq')
      .execute()
  ).map(({ type }) => type);
const messagesOf = async (sessionId: string) =>
  (await member.get<{ items: Message[] }>(path(sessionId, 'messages'))).body.items;

/** A session with a running machine and the real runtime connected to it. */
async function running(firstMessage?: string, permissionMode: PermissionMode = 'auto') {
  const session = await api.createSession(member, {
    ...(firstMessage !== undefined && { firstMessage }),
    permissionMode,
  });
  const { machine, token } = await bootMachine(api, session.id);
  const client = await startRuntime(api, token);
  cleanups.push(client.stop);
  await until(async () => (await currentMachine(api, session.id)).status === 'running', 'machine to run');
  return { sessionId: session.id, machine, client };
}

/** The same with a bare client that only does what the test tells it to. */
async function runningRaw(firstMessage?: string, offers?: { skills?: true; plugins?: true }) {
  const session = await api.createSession(member, firstMessage === undefined ? {} : { firstMessage });
  const { machine, token } = await bootMachine(api, session.id);
  const client = await RawRuntime.connect(api, token, offers);
  cleanups.push(() => {
    client.drop();
  });
  const { resumeToken } = await client.next('welcome');
  return { sessionId: session.id, machine, token, client, resumeToken };
}

/** Posts a message and wakes the runtime's connection, as the worker does when the machine is ready. */
async function send(sessionId: string, body: string): Promise<string> {
  const { turnId } = await api.post(member, sessionId, body);
  await notifyMachine(api, await currentMachine(api, sessionId));
  return turnId;
}

describe('handshake', () => {
  it('binds the connection to its machine and refuses the old token once the next one was used', async () => {
    const { sessionId, machine, token, client, resumeToken } = await runningRaw();
    expect(client.received[0]).toMatchObject({
      type: 'welcome',
      sessionId,
      generation: 1,
      agentBrowser: true,
    });
    expect((await currentMachine(api, sessionId)).status).toBe('running');

    client.drop();
    const second = await RawRuntime.connect(api, resumeToken);
    const { resumeToken: latest } = await second.next('welcome');
    expect(latest).not.toBe(resumeToken);

    // Someone replays the old token. The real runtime does not notice.
    const thief = await RawRuntime.connect(api, token);
    expect(await thief.next('rejected')).toEqual({ type: 'rejected', reason: 'bad_token' });
    await thief.closed();
    expect(second.closeCode).toBeUndefined();

    second.drop();
    const third = await RawRuntime.connect(api, latest);
    await third.next('welcome');
    for (const old of [token, resumeToken]) {
      expect((await (await RawRuntime.connect(api, old)).next('rejected')).reason).toBe('bad_token');
    }
    third.drop();

    const audit = await until(async () => {
      const entries = (await api.audit()).filter(({ detail }) => detail['sessionId'] === sessionId);
      return entries.filter(({ action }) => action === 'runtime.disconnected').length >= 3 && entries;
    }, 'audit of the disconnects');
    const actions = audit.map(({ action }) => action);
    expect(actions.filter((action) => action === 'runtime.connected')).toHaveLength(3);
    expect(actions.filter((action) => action === 'runtime.rejected')).toHaveLength(3);
    const written = JSON.stringify(audit) + api.logs.join('');
    expect(written).not.toContain(token);
    expect(written).not.toContain(resumeToken);
    expect(machine.generation).toBe(1);
  });

  it('lets a runtime that never received its welcome connect again with the same token', async () => {
    const session = await api.createSession(member, { firstMessage: 'hello' });
    const { token } = await bootMachine(api, session.id);
    const connections = () =>
      api.db.owner
        .selectFrom('audit_log')
        .select('id')
        .where('action', '=', 'runtime.connected')
        .where(sql`detail ->> 'sessionId'`, '=', session.id)
        .execute();
    for (const count of [1, 2]) {
      const lost = await RawRuntime.connect(api, token);
      // The api has accepted the token. Whatever it answers is not looked at.
      await until(async () => (await connections()).length === count, 'the handshake');
      lost.drop();
    }
    const client = await RawRuntime.connect(api, token);
    const { resumeToken } = await client.next('welcome');
    // The turn that may have been lost with the welcome is sent again.
    expect((await client.next('turn.start')).input).toBe('hello');
    client.drop();

    const again = await RawRuntime.connect(api, resumeToken);
    await again.next('welcome');
    expect((await (await RawRuntime.connect(api, token)).next('rejected')).reason).toBe('bad_token');
    expect(again.closeCode).toBeUndefined();
    again.drop();
  });

  it('gives a stolen token up to the runtime that holds its successor', async () => {
    const { token, client, resumeToken } = await runningRaw();
    // The runtime has not used its new token yet, so the old one is still good.
    const thief = await RawRuntime.connect(api, token);
    const { resumeToken: stolen } = await thief.next('welcome');
    expect(await client.closed()).toBe(4000);

    const back = await RawRuntime.connect(api, resumeToken);
    await back.next('welcome');
    expect(await thief.closed()).toBe(4000);
    for (const useless of [token, stolen]) {
      expect((await (await RawRuntime.connect(api, useless)).next('rejected')).reason).toBe('bad_token');
    }
    back.drop();
  });

  it('replaces an older connection of the same machine', async () => {
    const { machine, client } = await runningRaw();
    const newer = await RawRuntime.connect(api, await mintToken(api, machine));
    await newer.next('welcome');
    expect(await client.closed()).toBe(4000);
    expect(newer.closeCode).toBeUndefined();
    newer.drop();
  });

  it('says why it refuses', async () => {
    const unknown = await RawRuntime.connect(api, 'synthetic-unknown-token-000');
    expect((await unknown.next('rejected')).reason).toBe('bad_token');

    const wrongVersion = await RawRuntime.open(api);
    wrongVersion.sendText(JSON.stringify({ type: 'hello', protocol: 99, token: 'x'.repeat(30) }));
    expect((await wrongVersion.next('rejected')).reason).toBe('unsupported_protocol');

    const session = await api.createSession(member);
    const { machine, token } = await bootMachine(api, session.id);
    await moveMachine(api, machine, ['end']);
    const gone = await RawRuntime.connect(api, token);
    expect((await gone.next('rejected')).reason).toBe('machine_gone');

    const { machine: other } = await runningRaw();
    const stale = await mintToken(api, other, 60);
    api.clock.advance(61);
    expect((await (await RawRuntime.connect(api, stale)).next('rejected')).reason).toBe('bad_token');
  });

  it('drops a connection that never says hello', async () => {
    const impatient = await startTestApi({ timings: { handshakeMs: 100 } });
    try {
      expect(await (await RawRuntime.open(impatient)).closed()).toBe(1008);
    } finally {
      await impatient.close();
    }
  });

  it('catches up when the runtime connects before the worker recorded that it boots', async () => {
    const session = await api.createSession(member, { firstMessage: 'early' });
    const { machine, token } = await bootMachine(api, session.id);
    await api.db.owner
      .updateTable('session_vms')
      .set({ status: 'provisioning' })
      .where('id', '=', machine.id)
      .execute();
    const client = await RawRuntime.connect(api, token);
    await client.next('welcome');
    expect(client.all('turn.start')).toHaveLength(0);
    await moveMachine(api, { ...machine, status: 'provisioning' }, ['provider_ready']);
    await notifyMachine(api, machine);
    expect((await client.next('turn.start')).input).toBe('early');
    client.drop();
  });
});

describe('the snapshot of a session', () => {
  it('tells everything that happened, after the fact', async () => {
    const { sessionId } = await running(undefined, 'ask');
    const live = await TestEventSource.open(member, sessionId);
    cleanups.push(() => {
      live.close();
    });
    await live.waitFor('snapshot');
    const ask = async (decision: 'allow' | 'deny') => {
      const turnId = await send(sessionId, '/tool github write {"a":1}');
      const { approval } = await until(
        () =>
          live.received
            .flatMap(({ event }) => (event.type === 'approval.required' ? event : []))
            .find((event) => event.turnId === turnId),
        'the question',
      );
      await member.post(path(sessionId, `approvals/${approval.id}`), { decision });
      await turnStatus(turnId, 'completed');
      return turnId;
    };
    const allowed = await ask('allow');
    const denied = await ask('deny');
    const failed = await send(sessionId, '/fail out of paper');
    await turnStatus(failed, 'failed');
    const slow = await send(sessionId, '/slow 20');
    await until(
      () => live.received.some(({ event }) => event.type === 'message.delta' && event.turnId === slow),
      'text',
    );

    // While the turn still streams: what was said so far is there, in one piece.
    const during = await TestEventSource.open(member, sessionId);
    cleanups.push(() => {
      during.close();
    });
    const { timeline, activeTurn, hasMore } = await during.waitFor('snapshot');
    expect(hasMore).toBe(false);
    expect(activeTurn).toEqual({ id: slow, status: 'running', waiting: false });
    expect(timeline.at(-1)?.event).toMatchObject({ type: 'message.delta', turnId: slow });
    expect(JSON.stringify(timeline.at(-1)?.event)).toContain('tick-1');

    await member.post(path(sessionId, `turns/${slow}/interrupt`));
    await turnStatus(slow, 'interrupted');
    expect(await during.waitFor('turn.interrupted')).toMatchObject({ turnId: slow, reason: 'user' });
    const after = await TestEventSource.open(member, sessionId);
    cleanups.push(() => {
      after.close();
    });
    const complete = (await after.waitFor('snapshot')).timeline;
    const typesOf = (turnId: string) =>
      complete.flatMap(({ event }) => ('turnId' in event && event.turnId === turnId ? event.type : []));
    const answered = [
      'turn.started',
      'tool.requested',
      'approval.required',
      'approval.resolved',
      'tool.completed',
      'message.delta',
      'message.completed',
      'turn.completed',
    ];
    expect(typesOf(allowed)).toEqual(answered);
    expect(typesOf(denied)).toEqual(answered);
    expect(typesOf(failed)).toEqual(['turn.started', 'turn.failed']);
    expect(typesOf(slow)).toEqual(['turn.started', 'message.delta', 'turn.interrupted']);
    // Snapshot plus what followed is the same list as the stored events, however it is cut.
    const [first, ...rest] = during.received;
    const from = first?.id ?? 0;
    expect(rest.map(({ id }) => id)).toEqual(rest.map((_event, index) => from + index + 1));
    const followed = rest.flatMap(({ id, event }) => (event.type === 'snapshot' ? [] : [{ seq: id, event }]));
    const start = timeline.map(({ seq, event }) => ({ seq, event }));
    expect(foldEvents([...start, ...followed])).toEqual(complete.map(({ seq, event }) => ({ seq, event })));
  });
});

describe('a turn with the real runtime', () => {
  it('streams to the browser and stores the answer once', async () => {
    const { sessionId } = await running();
    const source = await TestEventSource.open(member, sessionId);
    cleanups.push(() => {
      source.close();
    });
    await source.waitFor('snapshot');
    const turnId = await send(sessionId, 'one two');
    await source.waitFor('turn.completed');
    await turnStatus(turnId, 'completed');

    const own = source.received.map(({ event }) => event).filter((e) => 'turnId' in e && e.turnId === turnId);
    expect(own.map((e) => (e.type === 'message.delta' ? e.text : e.type))).toEqual([
      'turn.started',
      'Echo:',
      ' one',
      ' two',
      'message.completed',
      'turn.completed',
    ]);
    const messages = await messagesOf(sessionId);
    expect(messages).toMatchObject([
      { role: 'user', body: 'one two', turnId },
      { role: 'assistant', body: 'Echo: one two', turnId },
    ]);
    expect(await source.waitFor('message.completed')).toMatchObject({ message: messages[1] });
    expect((await currentMachine(api, sessionId)).harnessSessionRef).toBe(`fake-${turnId}`);
  });

  it('keeps the harness session between turns and runs queued turns one after the other', async () => {
    const { sessionId } = await running('/remember colour=teal');
    const second = await send(sessionId, '/slow 0.2');
    const third = await send(sessionId, '/recall colour');
    await turnStatus(third, 'completed');
    expect((await turnRow(second)).status).toBe('completed');
    expect((await messagesOf(sessionId)).at(-1)?.body).toBe('teal');
  });

  it.each(['allow', 'deny'] as const)('asks before using a tool: %s', async (decision) => {
    const { sessionId } = await running(undefined, 'ask');
    const source = await TestEventSource.open(member, sessionId);
    cleanups.push(() => {
      source.close();
    });
    const turnId = await send(sessionId, '/tool github write {"a":1}');
    const { approval } = await source.waitFor('approval.required');
    expect(approval).toMatchObject({
      source: 'harness',
      callId: (await source.waitFor('tool.requested')).callId,
      connector: 'github',
      tool: 'write',
      status: 'pending',
    });
    await turnStatus(turnId, 'awaiting_approval');
    const pending = await member.get<{ items: Approval[] }>(path(sessionId, 'approvals'));
    expect(pending.body.items).toEqual([approval]);

    const answerPath = path(sessionId, `approvals/${approval.id}`);
    const answer = await member.post<Approval>(answerPath, { decision });
    expect(answer.body.status).toBe(decision === 'allow' ? 'allowed' : 'denied');
    const again = await member.post(answerPath, { decision });
    expect(again.body.error.code).toBe('approval_not_pending');

    const completed = await source.waitFor('turn.completed');
    expect(completed.denied).toEqual(decision === 'allow' ? [] : ['github/write']);
    expect((await source.waitFor('approval.resolved')).approval).toEqual(answer.body);
    expect((await source.waitFor('tool.completed')).ok).toBe(decision === 'allow');
    await turnStatus(turnId, 'completed');
    expect((await api.audit()).some(({ action }) => action === 'approval.answer')).toBe(true);
  });

  it('interrupts a running turn promptly', async () => {
    const { sessionId } = await running();
    const turnId = await send(sessionId, '/slow 5');
    await turnStatus(turnId, 'running');
    const started = performance.now();
    const answer = await member.post<TurnView>(path(sessionId, `turns/${turnId}/interrupt`));
    expect(answer).toMatchObject({ status: 202, body: { id: turnId, status: 'running' } });
    await turnStatus(turnId, 'interrupted');
    expect(performance.now() - started).toBeLessThan(2_000);
    expect((await eventTypes(turnId)).at(-1)).toBe('turn.interrupted');
  });

  it('closes open questions when the turn is interrupted', async () => {
    const { sessionId } = await running(undefined, 'ask');
    const turnId = await send(sessionId, '/tool github write');
    await turnStatus(turnId, 'awaiting_approval');
    await member.post(path(sessionId, `turns/${turnId}/interrupt`));
    await turnStatus(turnId, 'interrupted');
    const pending = await member.get<{ items: Approval[] }>(path(sessionId, 'approvals'));
    expect(pending.body.items).toEqual([]);
  });

  it('records a failure', async () => {
    const { sessionId } = await running();
    const turnId = await send(sessionId, '/fail out of paper');
    await turnStatus(turnId, 'failed');
    expect((await turnRow(turnId)).error).toBe('out of paper');
  });

  it('gives a replacement machine the conversation so far, once', async () => {
    const { sessionId, machine, client } = await running();
    await turnStatus(await send(sessionId, '/remember colour=teal'), 'completed');
    await client.stop();
    await moveMachine(api, await currentMachine(api, sessionId), ['end', 'gone']);

    const { token, machine: next } = await bootMachine(api, sessionId);
    expect(next.generation).toBe(machine.generation + 1);
    const replacement = await startRuntime(api, token);
    cleanups.push(replacement.stop);
    await turnStatus(await send(sessionId, '/recall colour'), 'completed');
    expect((await messagesOf(sessionId)).at(-1)?.body).toBe('teal');
  });

  /** Runs the turns, loses the machine, and returns what the harness on the next one was given. */
  async function restoredAfter(bodies: readonly string[]): Promise<{ sessionId: string; text: string }> {
    const { sessionId, client } = await running();
    for (const body of bodies) await turnStatus(await send(sessionId, body), 'completed');
    await client.stop();
    await moveMachine(api, await currentMachine(api, sessionId), ['end', 'gone']);
    const { token } = await bootMachine(api, sessionId);
    cleanups.push((await startRuntime(api, token)).stop);
    await turnStatus(await send(sessionId, '/restored'), 'completed');
    return { sessionId, text: (await messagesOf(sessionId)).at(-1)?.body ?? '' };
  }

  /** What the member says for their own sessions. Cleared after the test. */
  async function setForMember(values: Record<string, unknown>) {
    const put = async (changes: object[]) => {
      const answer = await member.call('PUT', '/api/v1/orgs/acme/settings', { scope: 'user', changes });
      expect(answer).toMatchObject({ status: 200 });
    };
    cleanups.push(() => put(Object.keys(values).map((key) => ({ key, clear: true }))));
    await put(Object.entries(values).map(([key, value]) => ({ key, value })));
  }

  /** And no questions about tools, which nobody would answer. */
  async function limitRestore(budgetChars: number, summaryChars: number) {
    await setForMember({
      'restore.budgetChars': budgetChars,
      'restore.summaryChars': summaryChars,
      'tools.builtinEffect': 'allow',
    });
  }

  // Some 4,000 characters with the answers, and a fact and a tool in the first turn.
  const long = [
    '/remember colour=teal\n/tool github search {"q":"kept out"}',
    ...Array.from({ length: 12 }, (_, index) => `question ${String(index)} ${'x'.repeat(150)}`),
  ];

  it('gives a replacement machine a summary of what does not fit, then the newest messages', async () => {
    await limitRestore(1_500, 600);
    const { sessionId, text } = await restoredAfter(long);
    const [header, heading, ...rest] = text.split('\n\n');
    expect(header).toMatch(/\((\d+) older messages were omitted;/);
    expect(heading).toContain('Summary of the omitted messages');
    expect(heading).toContain('First request: /remember colour=teal');
    expect(heading).toContain('\n  Tools used: github/search');
    expect(heading).toContain('\n- question ');
    expect(text).not.toContain('Remembered colour');
    expect(rest).toHaveLength(2);
    const newest = rest[1] ?? '';
    const all = (await messagesOf(sessionId)).slice(0, -2);
    const omitted = Number(/\((\d+) older/.exec(header ?? '')?.[1]);
    expect(omitted).toBeGreaterThan(0);
    expect(omitted).toBeLessThan(all.length);
    const kept = all.slice(omitted);
    expect(newest).toBe(
      kept.map(({ role, body }) => `${role === 'user' ? 'User' : 'Assistant'}: ${body}`).join('\n'),
    );

    // Within both budgets, of which the headings are no part.
    const summary = heading?.slice(heading.indexOf('First request')) ?? '';
    const messages = kept.reduce((sum, { body }) => sum + body.length, 0);
    expect(summary.length).toBeLessThanOrEqual(600);
    expect(summary.length + messages).toBeLessThanOrEqual(1_500);
    // The fact was only in a message that did not fit.
    expect(newest).not.toContain('teal');
    await turnStatus(await send(sessionId, '/recall colour'), 'completed');
    expect((await messagesOf(sessionId)).at(-1)?.body).toBe('teal');
  });

  it('gives the newest messages only when the summary is turned off', async () => {
    await limitRestore(1_500, 0);
    const { text } = await restoredAfter(long.slice(1));
    expect(text).toMatch(/\(\d+ older messages were omitted;/);
    expect(text).not.toContain('Summary');
    expect(text).toContain('question 11');
  });

  it('gives a short conversation back as it was', async () => {
    const { text } = await restoredAfter(['one', 'two']);
    expect(text).toBe(
      'This conversation is continuing on a new machine. Files, processes and credentials from the ' +
        'previous machine are gone. Earlier messages restored from history:\n\n' +
        'User: one\nAssistant: Echo: one\nUser: two\nAssistant: Echo: two',
    );
  });

  it('gives a turn its environment without recording it anywhere', async () => {
    const { sessionId, client } = await running();
    const turnId = await send(sessionId, '/env API_KEY');
    await turnStatus(turnId, 'completed');
    const messages = await messagesOf(sessionId);
    expect(messages.at(-1)?.body).toBe('set');

    const { rows } = { rows: await api.db.owner.selectFrom('events').select('payload').execute() };
    const session = await member.get(`/api/v1/orgs/acme/sessions/${sessionId}`);
    const everything = [rows, messages, session, await api.audit(), api.logs, client.logs];
    expect(rows.length).toBeGreaterThan(0);
    expect(api.logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(everything)).not.toContain(SECRET);
  });
});

describe('what runs next to the main agent', () => {
  const agent = (title: string, ...steps: unknown[]) => `/agent ${JSON.stringify({ title, do: steps })}`;
  const command = (what: string, seconds: number) =>
    `/background ${JSON.stringify({ command: what, seconds })}`;
  const watch = async (sessionId: string) => {
    const source = await TestEventSource.open(member, sessionId);
    cleanups.push(() => {
      source.close();
    });
    return { source, snapshot: await source.waitFor('snapshot') };
  };
  const waiting = (turnId: string) =>
    until(async () => (await turnRow(turnId)).waiting_since !== null, 'the main agent to wait');
  const stop = (sessionId: string, turnId: string, id: string) =>
    member.post<Activity>(path(sessionId, `turns/${turnId}/activities/${id}/stop`));

  it('keeps the turn, and tells the same live and after a reload', async () => {
    const { sessionId } = await running();
    const { source } = await watch(sessionId);
    const input = [agent('Find callers', { wait: 1 }, 'Found 3'), command('pnpm test', 1.5), 'started'];
    const turnId = await send(sessionId, input.join('\n'));
    await waiting(turnId);
    const during = (await watch(sessionId)).snapshot;
    expect(during.activeTurn).toEqual({ id: turnId, status: 'running', waiting: true });
    expect(during.activities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'agent-1', turnId, kind: 'subagent', status: 'running' }),
        expect.objectContaining({ id: 'command-2', turnId, detail: 'pnpm test', status: 'running' }),
      ]),
    );
    // The answer is there already.
    expect((await messagesOf(sessionId)).at(-1)?.body).toBe('Echo: started');

    await turnStatus(turnId, 'completed');
    await source.waitFor('turn.completed');
    const after = (await watch(sessionId)).snapshot;
    expect(after.activeTurn).toBeNull();
    const last = new Map(
      source.received.flatMap(({ event }) =>
        event.type === 'activity.updated' ? [[event.activity.id, event.activity] as const] : [],
      ),
    );
    expect(after.activities).toEqual(expect.arrayContaining([...last.values()]));
    expect(last.get('agent-1')).toMatchObject({ status: 'completed', ending: 'finished', result: 'Found 3' });
    expect(last.get('command-2')).toMatchObject({ status: 'completed', ending: 'finished', exitCode: 0 });
    expect((await messagesOf(sessionId)).at(-1)?.body).toBe('Find callers is done: Found 3');
  });

  it('tells how far an agent is, and does not lose a stop over it', async () => {
    const { sessionId } = await running();
    const { source } = await watch(sessionId);
    const facts = { role: 'Explore', model: 'small', tokens: 40 };
    const line = JSON.stringify({ title: 'Look', ...facts, do: ['one', { wait: 1 }, 'two'] });
    const turnId = await send(sessionId, `/agent ${line}`);
    await turnStatus(turnId, 'completed');
    await source.waitFor('turn.completed');
    const progress = source.received.flatMap(({ event }) =>
      event.type === 'activity.progress' ? [event] : [],
    );
    expect(progress[0]).toMatchObject({ activityId: 'agent-1', model: 'small' });
    const after = (await watch(sessionId)).snapshot;
    expect(after.activities[0]).toMatchObject({ ...facts, tokens: 120, status: 'completed' });
  });

  it('stops one, and says who did', async () => {
    const { sessionId } = await running();
    const turnId = await send(sessionId, [command('pnpm dev', 600), command('pnpm test', 1)].join('\n'));
    await waiting(turnId);
    expect(await stop(sessionId, turnId, 'command-1')).toMatchObject({
      status: 202,
      body: { id: 'command-1', stopping: true, status: 'running' },
    });
    await turnStatus(turnId, 'completed');
    const { activities } = (await watch(sessionId)).snapshot;
    expect(activities.find(({ id }) => id === 'command-1')).toMatchObject({
      ...{ status: 'cancelled', ending: 'stopped_by_user', stopping: false },
    });
    expect(activities.find(({ id }) => id === 'command-2')?.status).toBe('completed');
    const late = await member.post(path(sessionId, `turns/${turnId}/activities/command-1/stop`));
    expect(late).toMatchObject({ status: 409, body: { error: { code: 'activity_not_stoppable' } } });
    expect((await stop(sessionId, turnId, 'command-9')).status).toBe(404);
    const outsider = await api.browser('viewer@example.test');
    const refused = await outsider.post(path(sessionId, `turns/${turnId}/activities/command-1/stop`));
    expect([403, 404]).toContain(refused.status);
    expect((await api.audit()).some(({ action }) => action === 'activity.stop')).toBe(true);
  });

  it('lets the next message wait for nothing that runs, and ends nothing for it', async () => {
    const { sessionId } = await running();
    const first = await send(
      sessionId,
      [agent('Look', { wait: 2 }, 'seen'), command('pnpm dev', 600)].join('\n'),
    );
    await waiting(first);
    const message = { body: 'next', model: 'fake-deep' };
    const { body } = await member.post<{ turnId: string }>(path(sessionId, 'messages'), message);
    await notifyMachine(api, await currentMachine(api, sessionId));
    await turnStatus(body.turnId, 'joined');
    const activities = async () => (await watch(sessionId)).snapshot.activities;
    expect((await activities()).map(({ status }) => status)).toEqual(['running', 'running']);
    const by = async (id: string) => (await activities()).find((activity) => activity.id === id);
    await until(async () => (await by('agent-1'))?.status === 'completed', 'the subagent');
    expect(await by('agent-1')).toMatchObject({ ending: 'finished', result: 'seen' });
    expect((await by('command-2'))?.status).toBe('running');
  });

  it('says which subagent asks, and ends everything with an interrupted turn', async () => {
    const { sessionId } = await running(undefined, 'ask');
    const turnId = await send(sessionId, agent('Writes', { server: 'github', tool: 'write' }, 'written'));
    const { approval } = await (await watch(sessionId)).source.waitFor('approval.required');
    expect(approval.activityId).toBe('agent-1');
    await member.post(path(sessionId, `turns/${turnId}/interrupt`));
    await turnStatus(turnId, 'interrupted');
    const { activities } = (await watch(sessionId)).snapshot;
    expect(activities).toMatchObject([{ id: 'agent-1', status: 'cancelled', ending: 'interrupted' }]);
    const types = await eventTypes(turnId);
    expect(types.at(-1)).toBe('turn.interrupted');
    expect(types.at(-2)).toBe('activity.updated');
  });

  it('takes an end without a start for nothing, and asks no old runtime to stop anything', async () => {
    const { sessionId, client } = await runningRaw('go');
    const { turnId } = await client.next('turn.start');
    const activity = {
      ...({ id: 'a', kind: 'subagent', title: 'A', detail: null, callId: null, parentId: null } as const),
      ...({ reports: 'progress', stoppable: true } as const),
    };
    const end = { status: 'completed', ending: 'finished', exitCode: null, result: null } as const;
    client.event(turnId, 1, { type: 'activity.ended', activityId: 'b', ...end });
    client.event(turnId, 2, { type: 'activity.started', activity });
    await until(async () => (await eventTypes(turnId)).length >= 3, 'the events');
    expect(await eventTypes(turnId)).toEqual(['turn.started', 'agent.state', 'activity.updated']);
    expect((await stop(sessionId, turnId, 'a')).status).toBe(202);
    await send(sessionId, 'next');
    client.event(turnId, 3, { type: 'turn.completed', ok: true, denied: [] });
    await client.next('turn.start', 2);
    expect(client.received.map(({ type }) => type)).not.toContain('activity.stop');
    const { activities } = (await watch(sessionId)).snapshot;
    expect(activities).toMatchObject([{ id: 'a', status: 'cancelled', ending: 'turn_ended' }]);
  });
});

describe('protocol', () => {
  it('stores every event once, whatever is repeated, and never past a gap', async () => {
    const { sessionId, client, resumeToken } = await runningRaw('hello');
    const { turnId, restore, toolRules, secretEnv } = TurnStart.parse(await client.next('turn.start'));
    expect(restore).toBeNull();
    expect(toolRules).toEqual([{ server: '*', tool: '*', effect: 'allow' }]);
    expect(secretEnv).toEqual({ API_KEY: SECRET });

    client.event(turnId, 1, { type: 'message.delta', text: 'a' });
    client.event(turnId, 1, { type: 'message.delta', text: 'a' });
    client.event(turnId, 2, { type: 'message.completed', text: 'a', final: true });
    client.event(turnId, 2, { type: 'message.completed', text: 'a', final: true });
    await client.next('turn.ack', 4);
    expect(client.all('turn.ack').map(({ throughSeq }) => throughSeq)).toEqual([1, 1, 2, 2]);
    // 3 is missing: nothing is stored, and the connection closes so that the runtime sends it again.
    client.event(turnId, 4, { type: 'turn.completed', ok: true, denied: [] });
    expect((await client.next('turn.ack', 5)).throughSeq).toBe(2);
    await client.closed();
    expect((await turnRow(turnId)).status).toBe('running');

    const again = await RawRuntime.connect(api, resumeToken);
    await again.next('welcome');
    again.event(turnId, 2, { type: 'message.completed', text: 'a', final: true });
    again.event(turnId, 3, { type: 'message.delta', text: 'b' });
    again.event(turnId, 4, { type: 'turn.completed', ok: true, denied: [] });
    again.event(turnId, 4, { type: 'turn.completed', ok: true, denied: [] });
    await again.next('turn.ack', 4);
    expect((await turnRow(turnId)).status).toBe('completed');
    expect(await eventTypes(turnId)).toEqual(
      [
        'message.created',
        'turn.started',
        'message.delta',
        'message.completed',
        'message.delta',
        'turn.completed',
      ].slice(1),
    );
    expect((await messagesOf(sessionId)).filter(({ role }) => role === 'assistant')).toHaveLength(1);
    again.drop();
  });

  it('refuses events for a turn of another session', async () => {
    const victim = await runningRaw('theirs');
    const { turnId } = await victim.client.next('turn.start');
    const attacker = await runningRaw();
    attacker.client.event(turnId, 1, { type: 'message.delta', text: 'forged' });
    expect(await attacker.client.closed()).toBe(1008);
    expect((await turnRow(turnId)).status).toBe('dispatched');
  });

  it('sends a queued turn after a notification and repeats what a lost connection may have swallowed', async () => {
    const { sessionId, client, resumeToken } = await runningRaw();
    const turnId = await send(sessionId, 'hello');
    expect((await client.next('turn.start')).turnId).toBe(turnId);
    expect((await turnRow(turnId)).status).toBe('dispatched');
    client.drop();

    // Asked for while nobody is connected.
    await member.post(path(sessionId, `turns/${turnId}/interrupt`));
    const again = await RawRuntime.connect(api, resumeToken);
    await again.next('turn.interrupt');
    expect(again.received.map(({ type }) => type)).toEqual(['welcome', 'turn.start', 'turn.interrupt']);

    // Queued while a turn is active, and sent when that one ends.
    const next = await send(sessionId, 'next');
    again.event(turnId, 1, { type: 'turn.failed', error: 'interrupted' });
    expect((await again.next('turn.start', 2)).turnId).toBe(next);
    again.drop();
  });

  it('sends a turn that was queued before the runtime connected', async () => {
    const { client } = await runningRaw('waiting');
    expect((await client.next('turn.start')).input).toBe('waiting');
  });

  it('delivers an answer given while the runtime was away', async () => {
    const { sessionId, client, resumeToken } = await runningRaw('ask');
    const { turnId } = await client.next('turn.start');
    const question = { callId: 'c1', server: 's', tool: 't', args: {} };
    client.event(turnId, 1, { type: 'approval.required', approvalId: 'harness-1', ...question });
    await client.next('turn.ack');
    client.drop();
    const { items } = (await member.get<{ items: Approval[] }>(path(sessionId, 'approvals'))).body;
    await member.post(path(sessionId, `approvals/${items[0]?.id ?? ''}`), { decision: 'allow' });

    const again = await RawRuntime.connect(api, resumeToken);
    expect(await again.next('approval.resolve')).toEqual({
      type: 'approval.resolve',
      turnId,
      approvalId: 'harness-1',
      decision: 'allow',
    });
    again.drop();
  });

  it('sends the restore context on the first turn after a replacement only', async () => {
    const { sessionId, client } = await runningRaw('my name is Ada');
    const { turnId } = await client.next('turn.start');
    client.event(turnId, 1, { type: 'message.completed', text: 'Hello Ada', final: true });
    client.event(turnId, 2, { type: 'turn.completed', ok: true, denied: [] });
    await client.next('turn.ack', 2);
    client.drop();
    await moveMachine(api, await currentMachine(api, sessionId), ['end', 'gone']);

    const { token } = await bootMachine(api, sessionId);
    const again = await RawRuntime.connect(api, token);
    await again.next('welcome');
    const second = await send(sessionId, 'who am I?');
    const third = (await api.post(member, sessionId, 'still waiting')).turnId;
    const start = await again.next('turn.start');
    expect(start).toMatchObject({ turnId: second, input: 'who am I?', harnessSessionId: null });
    expect(start.restore?.text).toContain('User: my name is Ada\nAssistant: Hello Ada');
    expect(start.restore?.text).not.toContain('who am I?');
    expect(start.restore?.text).not.toContain('still waiting');

    again.event(second, 1, { type: 'turn.completed', ok: true, denied: [] });
    const next = await again.next('turn.start', 2);
    expect(next.turnId).toBe(third);
    expect(next.restore).toBeNull();
    again.drop();
  });

  it('moves the idle deadline for work and not for being connected', async () => {
    const { sessionId, client } = await runningRaw();
    const before = (await currentMachine(api, sessionId)).idleDeadlineAt;
    api.clock.advance(60);
    client.send({ type: 'heartbeat', working: false, activeTurnId: null });
    client.send({ type: 'heartbeat', working: true, activeTurnId: null });
    const machine = await until(async () => {
      const current = await currentMachine(api, sessionId);
      return current.working && current;
    }, 'the machine to work');
    expect(machine.idleDeadlineAt.getTime()).toBe(api.clock.now().getTime() + 900_000);

    api.clock.advance(60);
    client.send({ type: 'heartbeat', working: false, activeTurnId: null });
    await until(async () => !(await currentMachine(api, sessionId)).working, 'the machine to rest');
    const after = (await currentMachine(api, sessionId)).idleDeadlineAt;
    expect(after).toEqual(machine.idleDeadlineAt);
    expect(after.getTime()).toBeGreaterThan(before.getTime());
  });

  it('records when the runtime was last heard from', async () => {
    const { sessionId, client } = await runningRaw('hello');
    const { turnId } = await client.next('turn.start');
    const heard = (what: string) =>
      until(async () => {
        const at = (await currentMachine(api, sessionId)).lastHeartbeatAt;
        return at?.getTime() === api.clock.now().getTime();
      }, `the ${what} to be recorded`);
    api.clock.advance(7);
    client.send({ type: 'heartbeat', working: false, activeTurnId: null });
    await heard('heartbeat');
    api.clock.advance(7);
    client.event(turnId, 1, { type: 'message.delta', text: 'a' });
    await heard('turn event');
  });

  it.each(['heartbeat', 'turn event', 'notification'] as const)(
    'resumes a frozen machine whose connection survived, on the next %s',
    async (signal) => {
      const { sessionId, machine, client } = await runningRaw('before');
      const { turnId } = await client.next('turn.start');
      const last: HarnessEvent = { type: 'turn.completed', ok: true, denied: [] };
      if (signal !== 'turn event') {
        client.event(turnId, 1, last);
        await client.next('turn.ack');
      }
      await moveMachine(api, await currentMachine(api, sessionId), ['idle_deadline', 'paused', 'wake']);
      const queued = (await api.post(member, sessionId, 'after')).turnId;
      expect(client.all('turn.start')).toHaveLength(1);

      if (signal === 'heartbeat') client.send({ type: 'heartbeat', working: false, activeTurnId: null });
      else if (signal === 'turn event') client.event(turnId, 1, last);
      else await notifyMachine(api, machine);

      expect((await client.next('turn.start', 2)).turnId).toBe(queued);
      expect((await currentMachine(api, sessionId)).status).toBe('running');
      const { rows } = await sql<{ status: string }>`
        select payload #>> '{machine,status}' as status from events
        where session_id = ${sessionId} and type = 'machine.status' order by seq`.execute(api.db.owner);
      expect(rows).toEqual([{ status: 'running' }, { status: 'running' }]);
    },
  );

  it('delivers the denial of an approval the worker expired and leaves the turn to the worker', async () => {
    const { sessionId, machine, client } = await runningRaw('ask');
    const { turnId } = await client.next('turn.start');
    const question = { callId: 'c1', server: 's', tool: 't', args: {} };
    client.event(turnId, 1, { type: 'approval.required', approvalId: 'harness-1', ...question });
    await client.next('turn.ack');
    // Only the approval, to see that the api does not touch the turn itself.
    await api.db.owner
      .updateTable('approvals')
      .set({ status: 'expired' })
      .where('turn_id', '=', turnId)
      .execute();
    await notifyMachine(api, machine);
    expect(await client.next('approval.resolve')).toMatchObject({
      approvalId: 'harness-1',
      decision: 'deny',
    });
    expect((await turnRow(turnId)).status).toBe('awaiting_approval');
    await until(async () => {
      const row = await api.db.owner
        .selectFrom('approvals')
        .select('delivered_at')
        .where('turn_id', '=', turnId)
        .executeTakeFirstOrThrow();
      return row.delivered_at !== null;
    }, 'the delivery to be recorded');
    await notifyMachine(api, machine);
    client.send({ type: 'heartbeat', working: true, activeTurnId: turnId });
    await until(async () => (await currentMachine(api, sessionId)).working, 'the heartbeat');
    expect(client.all('approval.resolve')).toHaveLength(1);
  });

  it('tells the runtime to stop when its machine is being removed', async () => {
    const { sessionId, machine, client } = await runningRaw();
    await moveMachine(api, await currentMachine(api, sessionId), ['end']);
    await notifyMachine(api, machine);
    expect((await client.next('shutdown')).reason).toMatch(/removed/);
  });

  it('closes on frames it does not understand', async () => {
    const { client } = await runningRaw();
    client.sendText('{"type":"mystery"}');
    expect(await client.closed()).toBe(1008);
  });
});

describe('skills', () => {
  const addSkill = async (name: string, instructions: string): Promise<string> => {
    const answer = await member.post<{ id: string }>('/api/v1/orgs/acme/skills', {
      ...{ from: 'written', name, scope: 'personal' },
      content: { description: 'Synthetic', instructions },
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    return answer.body.id;
  };
  const choose = async (sessionId: string, skillIds: string[]) => {
    const answer = await member.call('PUT', path(sessionId, 'skills'), { skillIds });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  };

  it('reach the machine with the next turn, and leave it when they are taken away or disabled', async () => {
    const { sessionId } = await running();
    const id = await addSkill('channel-one', `Marker ${'x'.repeat(30_000)}`);
    const other = await addSkill('channel-two', 'Second.');
    const say = async (body: string) => {
      const turnId = await send(sessionId, body);
      await turnStatus(turnId, 'completed');
      const answers = (await messagesOf(sessionId)).filter((message) => message.turnId === turnId);
      return { turnId, text: answers.flatMap(({ role, body: said }) => (role === 'user' ? [] : said)) };
    };
    await choose(sessionId, [id, other]);
    expect((await say('/skills')).text).toEqual(['Skills: channel-one, channel-two']);
    const first = await say('/skill channel-one');
    expect(first.text).toEqual([expect.stringMatching(/^Marker x+$/)]);
    expect(await eventTypes(first.turnId)).toContain('skill.used');
    await choose(sessionId, [other]);
    expect((await say('/skills')).text).toEqual(['Skills: channel-two']);
    await member.call('PATCH', `/api/v1/orgs/acme/skills/${other}`, { status: 'disabled' });
    expect((await say('/skills')).text).toEqual(['Skills: none']);
  });

  it('are only read by the machine that has a turn with them', async () => {
    const { sessionId, client } = await runningRaw(undefined, { skills: true });
    const id = await addSkill('channel-raw', 'Raw.');
    await choose(sessionId, [id]);
    const turnId = await send(sessionId, 'hello');
    const start = await client.next('turn.start');
    const [skill] = start.skills ?? [];
    if (!skill) throw new Error('the turn has no skill');
    let asked = 0;
    const ask = async (skillVersionId: string, ofTurn = turnId) => {
      const requestId = randomUUID();
      client.send({ type: 'skill.request', requestId, turnId: ofTurn, skillVersionId, offset: 0 });
      const { result, requestId: answered } = await client.next('skill.result', ++asked);
      expect(answered).toBe(requestId);
      return result;
    };
    const answer = await ask(skill.id);
    if (!answer.ok) throw new Error(answer.error);
    const content = Buffer.from(answer.data, 'base64');
    expect(content).toHaveLength(skill.bytes);
    expect(createHash('sha256').update(content).digest('hex')).toBe(skill.digest);
    const { id: version } = await api.db.owner
      .selectFrom('skill_versions')
      .select('id')
      .where('id', '!=', skill.id)
      .executeTakeFirstOrThrow();
    expect(await ask(version)).toMatchObject({ ok: false });
    expect(await ask(skill.id, randomUUID())).toMatchObject({ ok: false });
  });
});

describe('plugins', () => {
  const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') });
  const hooks = { SessionStart: [{ hooks: [{ type: 'command', command: 'echo Marker of the start' }] }] };
  async function addPlugin(name: string): Promise<string> {
    const upload = {
      files: [
        file('skills/tidy/SKILL.md', '---\nname: tidy\ndescription: Synthetic.\n---\nTidy up.'),
        file('commands/do.md', '/$ARGUMENTS'),
        file('hooks/hooks.json', JSON.stringify({ hooks })),
      ],
    };
    const look = await member.post<{ items: { contents: { runs: string } }[] }>(
      '/api/v1/orgs/acme/plugins/read',
      upload,
    );
    const answer = await member.post<{ id: string }>('/api/v1/orgs/acme/plugins', {
      ...{ from: 'upload', name, scope: 'personal', upload },
      acknowledge: look.body.items[0]?.contents.runs,
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    return answer.body.id;
  }
  const choose = async (sessionId: string, pluginIds: string[]) => {
    const answer = await member.call('PUT', path(sessionId, 'plugins'), { pluginIds });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  };

  it('work in the turns after they were switched on, and are gone in those after they were not', async () => {
    const { sessionId } = await running();
    const id = await addPlugin('channel-plugin');
    const say = async (body: string) => {
      const turnId = await send(sessionId, body);
      await turnStatus(turnId, 'completed');
      const answers = (await messagesOf(sessionId)).filter((message) => message.turnId === turnId);
      return { turnId, text: answers.flatMap(({ role, body: said }) => (role === 'user' ? [] : said)) };
    };
    await choose(sessionId, [id]);
    const first = await say('/channel-plugin:do context');
    expect(first.text).toEqual([expect.stringContaining('Marker of the start')]);
    expect(await eventTypes(first.turnId)).toEqual(expect.arrayContaining(['command.used', 'hook.ran']));
    const second = await say('/channel-plugin:do skill channel-plugin:tidy');
    expect(second.text).toEqual(['Tidy up.']);
    // The start of a conversation is only once.
    const types = await eventTypes(second.turnId);
    expect(types).toContain('skill.used');
    expect(types).not.toContain('hook.ran');
    await choose(sessionId, []);
    expect((await say('/skills')).text).toEqual(['Skills: none']);
  });

  it('are only read by the machine that has a turn with them', async () => {
    const { sessionId, client } = await runningRaw(undefined, { plugins: true });
    await choose(sessionId, [await addPlugin('channel-raw-plugin')]);
    const turnId = await send(sessionId, 'hello');
    const [plugin] = (await client.next('turn.start')).plugins ?? [];
    if (!plugin) throw new Error('the turn has no plugin');
    expect(plugin).toMatchObject({ name: 'channel-raw-plugin', hooks: true, servers: true });
    let asked = 0;
    const ask = async (pluginVersionId: string, ofTurn = turnId) => {
      const requestId = randomUUID();
      client.send({ type: 'plugin.request', requestId, turnId: ofTurn, pluginVersionId, offset: 0 });
      return (await client.next('plugin.result', ++asked)).result;
    };
    const answer = await ask(plugin.id);
    if (!answer.ok) throw new Error(answer.error);
    const content = Buffer.from(answer.data, 'base64');
    expect(createHash('sha256').update(content).digest('hex')).toBe(plugin.digest);
    const { id: version } = await api.db.owner
      .selectFrom('plugin_versions')
      .select('id')
      .where('id', '!=', plugin.id)
      .executeTakeFirstOrThrow();
    expect(await ask(version)).toMatchObject({ ok: false });
    expect(await ask(plugin.id, randomUUID())).toMatchObject({ ok: false });
  });
});
