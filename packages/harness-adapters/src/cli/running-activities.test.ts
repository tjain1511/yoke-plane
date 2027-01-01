import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentChoice, HarnessEvent } from '@yoke/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeHarness, createTurnControl, type TurnControl, type TurnInput } from '../index.ts';

const SECRET = 'synthetic-secret-value';
let workdir: string;
beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'yoke-running-'));
});
afterEach(() => rm(workdir, { recursive: true, force: true }));

/** Runs the scripted harness, and calls back with each event while it goes on. */
async function play(
  input: string,
  during: (event: HarnessEvent, control: TurnControl) => void | Promise<void> = () => undefined,
) {
  const control = createTurnControl();
  const events: HarnessEvent[] = [];
  const turn: TurnInput = {
    ...{ turnId: '0193f3a0-0000-7000-8000-000000000001', harnessSessionId: null, input, restore: null },
    ...{ workdir, model: null, reasoningEffort: null, permissionMode: 'auto' },
    ...{ secretEnv: { TOKEN: SECRET }, toolRules: [], gatewayUrl: null },
  };
  const harness = createFakeHarness();
  await harness.prepare(turn);
  for await (const event of harness.run(turn, control)) {
    events.push(event);
    await during(event, control);
  }
  return events;
}
const line = (kind: 'agent' | 'background' | 'ask', value: object) => `/${kind} ${JSON.stringify(value)}`;

describe('progress', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is said at once, then now and then, and at last at the end', async () => {
    const { RunningActivities } = await import('./running-activities.ts');
    const said: unknown[] = [];
    const output = {
      activityStarted: () => undefined,
      activityProgress: (_id: string, progress: unknown) => said.push(progress),
      activityEnded: () => said.push('ended'),
      agentState: () => undefined,
    };
    const running = new RunningActivities(output as never, () => undefined, {
      ...{ followUpMs: 1, outputMs: 1 },
    });
    running.started({
      ...{ id: 'a', kind: 'subagent', title: 'A', detail: null, callId: null, parentId: null },
      reports: 'progress',
    });
    for (const tokens of [1, 2, 3]) running.progress('a', { tokens });
    expect(said).toEqual([{ tokens: 1 }]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(said).toEqual([{ tokens: 1 }, { tokens: 3 }]);
    running.progress('a', { model: 'small' });
    running.progress('b', { tokens: 9 });
    running.ended('a', { status: 'completed', ending: 'finished', exitCode: null, result: null });
    expect(said.slice(2)).toEqual([{ tokens: 3, model: 'small' }, 'ended']);
  });
});

describe('the scripted harness', () => {
  it('says what an agent is, and what it uses', async () => {
    const events = await play(
      line('agent', { title: 'Look', role: 'Explore', model: 'small', tokens: 50, do: ['one', 'two'] }),
    );
    const start = events.find((event) => event.type === 'activity.started');
    expect(start).toMatchObject({ activity: { title: 'Look', role: 'Explore' } });
    const last = events.findLast((event) => event.type === 'activity.progress');
    expect(last).toMatchObject({ model: 'small', tokens: 100 });
  });

  it('really runs a command, whose output can be read without its secrets', async () => {
    let read: unknown;
    const events = await play(
      line('background', {
        ...{ command: 'echo "token $TOKEN"; echo problem >&2; sleep 1; exit 3', seconds: 1, real: true },
      }),
      async (event, control) => {
        if (event.type !== 'activity.started') return;
        await vi.waitFor(() => {
          expect(control.readOutput(event.activity.id, 1_000)?.text).toContain('problem');
        });
        read = control.readOutput(event.activity.id, 1_000);
        expect(control.readOutput('other', 10)).toBeUndefined();
      },
    );
    expect(read).toMatchObject({ bytes: `token ${SECRET}\nproblem\n`.length });
    expect(JSON.stringify([read, events])).not.toContain(SECRET);
    expect(events.find((event) => event.type === 'activity.ended')).toMatchObject({
      ...{ status: 'failed', exitCode: 3 },
    });
  });

  it('ends a real command with all that it started', async () => {
    const events = await play(
      line('background', { command: 'sleep 300 & sleep 300', seconds: 1, real: true }),
      (event, control) => {
        if (event.type === 'activity.started') control.stopActivity(event.activity.id);
      },
    );
    expect(events.find((event) => event.type === 'activity.ended')).toMatchObject({ status: 'cancelled' });
  });

  const typesOf = (events: HarnessEvent[]) =>
    events.flatMap((event) =>
      event.type === 'message.completed' ? [event.text] : event.type === 'message.taken' ? ['took it'] : [],
    );

  it('takes a message while an agent runs, and between two steps', async () => {
    const beside = await play(
      line('agent', { title: 'Look', do: [{ wait: 1 }, 'one'] }),
      (event, control) => {
        if (event.type === 'agent.state' && event.state === 'waiting') {
          control.sendMessage({ id: 'm1', text: 'And the tests?' });
        }
      },
    );
    expect(typesOf(beside)).toContain('took it');
    expect(typesOf(beside).some((text) => text.includes('And the tests?'))).toBe(true);
    const between = await play('/slow 1\n/slow 1', (event, control) => {
      if (event.type === 'message.delta') control.sendMessage({ id: 'm1', text: 'And the tests?' });
    });
    // In front of what was still to do.
    expect(typesOf(between).indexOf('took it')).toBe(1);
    expect(typesOf(between)).toHaveLength(4);
  });

  it('has a command and an agent that outlive every message', async () => {
    const sent = ['one', '/model', '/mode'];
    const choice: AgentChoice = {
      ...{ model: 'fake-deep', reasoningEffort: null, permissionMode: 'plan' },
      toolRules: [],
    };
    const events = await play(
      [
        line('background', { command: 'serve', seconds: 3 }),
        line('agent', { title: 'Look', do: [{ wait: 2 }, 'found it'] }),
      ].join('\n'),
      (event, control) => {
        if (event.type !== 'agent.state' || event.state !== 'waiting') return;
        const text = sent.shift();
        if (text !== undefined) control.sendMessage({ id: text, text, ...(text !== 'one' && { choice }) });
      },
    );
    const ends = events.flatMap((event) => (event.type === 'activity.ended' ? [event.ending] : []));
    expect(ends).toEqual(['finished', 'finished']);
    const lastAnswer = events.findIndex(
      (event) => event.type === 'message.completed' && event.text === 'Mode: plan',
    );
    expect(lastAnswer).toBeGreaterThan(0);
    expect(events.findIndex((event) => event.type === 'activity.ended')).toBeGreaterThan(lastAnswer);
    expect(typesOf(events).join()).toContain('Model: fake-deep');
    expect(typesOf(events).at(-1)).toBe('Look is done: found it');
  });

  it('stops alone, while its agent goes on and hears what a person says', async () => {
    const events = await play(
      `${line('agent', { title: 'Look', do: [{ wait: 1 }, 'one', { wait: 1 }, 'two'] })}\n/slow 60`,
      (event, control) => {
        if (event.type === 'message.delta') control.pause();
        if (event.type === 'activity.started') {
          control.messageActivity(event.activity.id, { id: 'm2', text: 'Be quick' });
        }
      },
    );
    expect(events).toContainEqual({ type: 'agent.state', state: 'waiting', stopped: true });
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'activity.message', text: 'Told: Be quick' }),
    );
    expect(events.find((event) => event.type === 'activity.ended')).toMatchObject({ status: 'completed' });
  });

  it('asks a person, and has the answer', async () => {
    const ask = line('ask', { question: 'Which colour?', options: ['Red', 'Blue'] });
    const events = await play(ask, (event, control) => {
      if (event.type === 'approval.required') {
        control.resolveApproval(event.approvalId, 'allow', { q1: ['Blue'] });
      }
    });
    expect(typesOf(events)).toEqual(['Answered: Blue']);
  });
});
