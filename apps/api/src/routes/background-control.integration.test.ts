import type {
  Activity,
  Approval,
  HarnessModelsView,
  Message,
  StoredSessionEvent,
  TurnView,
} from '@yoke/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, notifyMachine, startRuntime } from '../testing/runtime.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let api: TestApi;
let member: TestBrowser;
let member2: TestBrowser;
const cleanups: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  api = await startTestApi();
  [member, member2] = await Promise.all([
    api.browser('member@example.test'),
    api.browser('member2@example.test'),
  ]);
});
afterAll(() => api.close());
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Problem {
  error: { code: string; details?: { reason?: string } };
}
const agent = (title: string, ...steps: unknown[]) => `/agent ${JSON.stringify({ title, do: steps })}`;
const command = (line: string) => `/background ${JSON.stringify({ command: line, seconds: 600 })}`;

/** A session of the member with a runtime, and its first turn. */
async function start(body: string, change: object = {}) {
  const session = await api.createSession(member);
  const { machine, token } = await bootMachine(api, session.id);
  const { stop } = await startRuntime(api, token);
  cleanups.push(stop);
  const path = (rest: string) => `/api/v1/orgs/acme/sessions/${session.id}/${rest}`;
  const send = async (text: string, change: object = {}) => {
    const { status, body: accepted } = await member.post<{ turnId: string }>(path('messages'), {
      body: text,
      ...change,
    });
    expect(status).toBe(202);
    await notifyMachine(api, machine);
    return accepted.turnId;
  };
  const turnId = await send(body, change);
  const events = async (): Promise<StoredSessionEvent[]> => {
    const rows = await api.db.owner
      .selectFrom('events')
      .select('payload')
      .where('session_id', '=', session.id)
      .orderBy('seq')
      .execute();
    return rows.map(({ payload }) => payload);
  };
  const waiting = (stopped?: boolean) =>
    until(
      async () =>
        (await events()).some(
          (event) => event.type === 'agent.state' && event.state === 'waiting' && event.stopped === stopped,
        ),
      'the main agent to wait',
    );
  const turn = async (id: string) => (await member.get<TurnView>(path(`turns/${id}`))).body;
  const status = (id: string, wanted: TurnView['status']) =>
    until(async () => (await turn(id)).status === wanted, `the turn to be ${wanted}`);
  const answers = async () =>
    (await member.get<{ items: Message[] }>(path('messages'))).body.items.flatMap((message) =>
      message.role === 'assistant' ? [message.body] : [],
    );
  const activity = async (id: string): Promise<Activity | undefined> => {
    const row = await api.db.owner
      .selectFrom('session_activities')
      .select('activity')
      .where('session_id', '=', session.id)
      .where('id', '=', id)
      .executeTakeFirst();
    return row?.activity;
  };
  return { session, path, send, turnId, events, waiting, turn, status, answers, activity };
}

describe('a message while the turn runs', () => {
  it('goes to the main agent at once when only something in the background runs', async () => {
    const { send, turnId, waiting, turn, status, answers, activity, events } = await start(command('serve'));
    await waiting();
    const second = await send('And now?');
    await status(second, 'joined');
    expect(await turn(second)).toMatchObject({ joinedTurnId: turnId });
    expect(await events()).toContainEqual({ v: 1, type: 'turn.joined', turnId: second, into: turnId });
    await until(async () => (await answers()).length === 2, 'the answer');
    expect((await activity('command-1'))?.status).toBe('running');
    // Whatever it wants: the agent changes, and the command does not notice.
    const third = await send('/model', { model: 'fake-deep' });
    await status(third, 'joined');
    await until(async () => (await answers()).at(-1)?.startsWith('Model: fake-deep') === true, 'the model');
    const fourth = await send('/mode', { permissionMode: 'plan' });
    await status(fourth, 'joined');
    await until(async () => (await answers()).at(-1) === 'Mode: plan', 'the mode');
    expect((await activity('command-1'))?.status).toBe('running');
    expect((await turn(turnId)).status).toBe('running');
  });

  it('does not wait for a subagent, even for one that asks for something', async () => {
    const { send, waiting, status, answers, activity, path } = await start(
      agent('Look', { server: 'other', tool: 'write' }, 'done'),
      { permissionMode: 'ask' },
    );
    await waiting();
    const open = async () => (await member.get<{ items: Approval[] }>(path('approvals'))).body.items;
    await until(async () => (await open()).length === 1, 'what it asks');
    await status(await send('Hello'), 'joined');
    await until(async () => (await answers()).some((text) => text === 'Echo: Hello'), 'the answer');
    expect((await activity('agent-1'))?.status).toBe('running');
    expect(await open()).toHaveLength(1);
  });

  it('gives the agent several at once, and one with another choice after those before it', async () => {
    const { send, status, turnId, turn, answers, events } = await start(`${command('serve')}\n/slow 1`);
    await until(async () => (await events()).some(({ type }) => type === 'message.delta'), 'its work');
    const second = await send('/model', { model: 'fake-deep' });
    const third = await send('/model', { model: 'fake-standard' });
    await status(third, 'joined');
    expect((await turn(second)).status).toBe('joined');
    await until(async () => (await answers()).length >= 3, 'the answers');
    const models = (await answers()).filter((text) => text.startsWith('Model:'));
    expect(models.map((text) => text.split(',')[0])).toEqual(['Model: fake-deep', 'Model: fake-standard']);
    expect((await turn(turnId)).status).toBe('running');
  });

  it('waits for the agent, unless a person wants it to be read after the step', async () => {
    const { send, path, status, turnId, answers, events } = await start('/slow 2\n/slow 600');
    await until(async () => (await events()).some(({ type }) => type === 'message.delta'), 'its work');
    const second = await send('/slow 1');
    expect((await member2.post(path(`turns/${second}/send-now`))).status).toBe(404);
    expect((await member.post(path(`turns/${turnId}/send-now`))).status).toBe(409);
    expect((await member.post(path(`turns/${second}/send-now`))).status).toBe(202);
    await status(second, 'joined');
    expect((await events()).filter(({ type }) => type === 'turn.hurried')).toHaveLength(1);
    expect(await answers()).toEqual([]);
    expect(await member.post(path(`turns/${second}/interrupt`))).toMatchObject({ status: 409 });
    await member.post(path(`turns/${turnId}/interrupt`));
    await status(turnId, 'interrupted');
    const last = await send('bye');
    await status(last, 'completed');
  });

  it('can be sent so that it is read after the step, as the answer to a question is', async () => {
    const { send, status, turnId, path, events } = await start('/slow 2\n/slow 600');
    await until(async () => (await events()).some(({ type }) => type === 'message.delta'), 'its work');
    const answer = await send('/slow 1', { sendNow: true });
    await status(answer, 'joined');
    // Another model would change the work at hand.
    const other = await send('/model', { model: 'fake-deep', sendNow: true });
    expect((await member.get<{ status: string }>(path(`turns/${other}`))).body.status).toBe('queued');
    const hurried = (await events()).flatMap((event) => (event.type === 'turn.hurried' ? event.turnId : []));
    expect(hurried).toEqual([answer]);
    await member.post(path(`turns/${other}/interrupt`));
    await member.post(path(`turns/${turnId}/interrupt`));
    await status(turnId, 'interrupted');
    // Nothing runs, so there is nothing to hurry for.
    await status(await send('bye', { sendNow: true }), 'completed');
    expect((await events()).filter(({ type }) => type === 'turn.hurried')).toHaveLength(1);
  });

  it('tells the agent what it is about', async () => {
    const { send, path, turnId, waiting, answers, status } = await start(
      [agent('Look', 'Found the cause'), command('serve')].join('\n'),
    );
    await waiting();
    const about = { turnId, activityId: 'agent-1' };
    await until(async () => (await answers()).length > 0, 'the answer');
    const second = await send('What cause?', { about });
    await status(second, 'joined');
    await until(async () => (await answers()).some((text) => text.includes('Found the cause')), 'the answer');
    const { items } = (await member.get<{ items: Message[] }>(path('messages'))).body;
    expect(items.find((message) => message.turnId === second)).toMatchObject({
      ...{ body: 'What cause?', about: { ...about, title: 'Look' } },
    });
    const unknown = { body: 'x', about: { turnId, activityId: 'nothing' } };
    expect((await member.post(path('messages'), unknown)).status).toBe(404);
  });
});

describe('the background', () => {
  it('goes on when only the main agent is stopped, and is stopped as a whole', async () => {
    const { session, path, turnId, waiting, activity, status, events } = await start(
      [command('serve'), command('watch'), '/slow 600'].join('\n'),
    );
    await until(async () => (await activity('command-2'))?.status === 'running', 'both');
    const stopped = await member.post(path(`turns/${turnId}/interrupt`), { keepBackground: true });
    expect(stopped.status).toBe(202);
    await waiting(true);
    expect((await activity('command-1'))?.status).toBe('running');
    const all = path(`turns/${turnId}/activities/stop`);
    expect((await member2.post(all)).status).toBe(404);
    expect(await member.post(all)).toMatchObject({ status: 202, body: { items: [{}, {}] } });
    await status(turnId, 'interrupted');
    expect((await events()).at(-1)).toMatchObject({ type: 'turn.interrupted', reason: 'user' });
    const actions = (await api.audit()).filter(({ detail }) => detail['sessionId'] === session.id);
    expect(actions.map(({ action }) => action)).toEqual(
      expect.arrayContaining(['activity.stop_all', 'turn.interrupt']),
    );
  });

  it('has an agent that a person can write to', async () => {
    const { path, turnId, activity, events, status } = await start(
      agent('Look', { wait: 2 }, 'first', { wait: 1 }, 'second'),
    );
    await until(async () => (await activity('agent-1'))?.status === 'running', 'the agent');
    const messages = path(`turns/${turnId}/activities/agent-1/messages`);
    const body = { body: 'Only the docs' };
    expect((await member2.post(messages, body)).status).toBe(404);
    expect(await member.post(messages, body)).toMatchObject({ status: 202, body: { takenOver: true } });
    await until(
      async () =>
        (await events()).some(
          (event) => event.type === 'activity.message' && event.text === 'Told: Only the docs',
        ),
      'its answer',
    );
    expect(await events()).toContainEqual(
      expect.objectContaining({ type: 'activity.message', from: 'person', text: 'Only the docs' }),
    );
    await status(turnId, 'completed');
    expect((await activity('agent-1'))?.takenOver).toBe(true);
    const late = await member.post<Problem>(messages, body);
    expect(late).toMatchObject({ status: 409, body: { error: { details: { reason: 'ended' } } } });
  });

  it('is supported as the harness says', async () => {
    const { items } = (await member.get<{ items: HarnessModelsView[] }>('/api/v1/orgs/acme/harness-models'))
      .body;
    const fake = items.find(({ harness }) => harness === 'fake');
    expect(fake?.background).toEqual({ messages: true, keepsBackground: true });
  });
});

describe('a question of the agent', () => {
  const ask = `/ask ${JSON.stringify({ question: 'Which colour?', options: ['Red', 'Blue'] })}`;
  const pending = async (path: (rest: string) => string) => {
    const open = async () => (await member.get<{ items: Approval[] }>(path('approvals'))).body.items;
    await until(async () => (await open()).length === 1, 'the question');
    const [approval] = await open();
    if (!approval) throw new Error('no question');
    return { approval, answer: (body: object) => member.post(path(`approvals/${approval.id}`), body) };
  };

  it('is answered where permissions are', async () => {
    const { path, turnId, status, answers, events } = await start(ask);
    const { approval, answer } = await pending(path);
    expect(approval.questions).toMatchObject([{ id: 'q1', options: [{ label: 'Red' }, { label: 'Blue' }] }]);
    expect((await answer({ decision: 'allow' })).status).toBe(400);
    expect((await answer({ decision: 'allow', answers: { other: ['x'] } })).status).toBe(400);
    expect((await answer({ decision: 'allow', answers: { q1: ['Red', 'Blue'] } })).status).toBe(400);
    const given = { q1: ['Blue'] };
    expect(await answer({ decision: 'allow', answers: given })).toMatchObject({
      ...{ status: 200, body: { status: 'allowed', answers: given } },
    });
    await status(turnId, 'completed');
    expect(await answers()).toEqual(['Answered: Blue']);
    expect((await events()).filter(({ type }) => type === 'approval.resolved')).toHaveLength(1);
  });

  it('can be left without an answer', async () => {
    const { path, turnId, status, answers } = await start(ask);
    expect((await (await pending(path)).answer({ decision: 'deny' })).status).toBe(200);
    await status(turnId, 'completed');
    expect(await answers()).toEqual(['Nobody answered']);
  });
});
