// Messages next to a command in the background with the real CLIs. Only the model is a stand-in, so this needs
// neither an account nor a budget, but an image with the CLIs in it.
import { existsSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type AgentChoice, HarnessEvent } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { createAntigravityHarness, createCodexHarness, createTurnControl } from './index.ts';
import { type Call, KEY, STANDS } from './testing/cli-stands.ts';
import { GeminiStub } from './testing/gemini-stub.ts';
import { ModelStub, type StubPart } from './testing/model-stub.ts';
import { rule } from './testing/run-fixture.ts';

const choice = (permissionMode: AgentChoice['permissionMode']): AgentChoice => ({
  ...{ model: null, reasoningEffort: null, permissionMode },
  toolRules: [rule('*', '*', permissionMode === 'ask' ? 'ask' : 'allow')],
});
const FOREVER = 'while true; do echo beat >> beats.txt; sleep 0.2; done';

it.each(Object.keys(STANDS))('%s: no message ends a command, whatever mode it wants', async (kind) => {
  const stand = await STANDS[kind]?.();
  if (!stand) throw new Error(kind);
  const workdir = await mkdtemp(join(homedir(), 'background-'));
  const beats = async () => (await stat(join(workdir, 'beats.txt'))).size;
  const made = (name: string) => existsSync(join(workdir, name));
  const messages: { calls: Call[]; choice: AgentChoice }[] = [
    { calls: [{ run: 'touch asked.txt' }], choice: choice('ask') },
    { calls: [{ run: 'touch declined.txt' }], choice: choice('ask') },
    { calls: [{ run: 'touch planned.txt' }], choice: choice('plan') },
    { calls: [{ run: 'touch free.txt' }], choice: choice('auto') },
  ];
  const input = {
    ...{ turnId: 'turn', input: 'go', restore: null, harnessSessionId: null, gatewayUrl: null },
    ...{ ...choice('auto'), secretEnv: stand.secretEnv, workdir },
  };
  const events: HarnessEvent[] = [];
  const beaten: number[] = [];
  let command = '';
  /** Messages that the agent has. */
  let taken = 0;
  let sent = 0;
  try {
    await stand.adapter.prepare(input);
    stand.plan({ background: FOREVER });
    const control = createTurnControl();
    // It would run for ever, like its command.
    AbortSignal.timeout(60_000).addEventListener('abort', () => {
      control.interrupt();
    });
    for await (const event of stand.adapter.run(input, control)) {
      events.push(HarnessEvent.parse(event));
      if (event.type === 'activity.started') command = event.activity.id;
      if (event.type === 'approval.required') {
        const declined = JSON.stringify(event.args).includes('declined');
        control.resolveApproval(event.approvalId, declined ? 'deny' : 'allow');
      }
      if (event.type === 'message.taken') taken++;
      if (event.type !== 'agent.state' || event.state !== 'waiting' || taken < sent) continue;
      await sleep(500);
      beaten.push(await beats());
      const next = messages[sent];
      if (next) {
        stand.plan(...next.calls);
        sent++;
        control.sendMessage({
          id: crypto.randomUUID(),
          text: `message ${String(sent)}`,
          choice: next.choice,
        });
      } else control.stopActivity(command);
    }
    const story = JSON.stringify(events.filter(({ type }) => type !== 'usage.reported'));
    expect(taken, story).toBe(4);
    expect(events.filter(({ type }) => type === 'approval.required')).toHaveLength(2);
    const files = ['asked.txt', 'declined.txt', 'planned.txt', 'free.txt'];
    expect(files.filter(made), story).toEqual(['asked.txt', 'free.txt']);
    // It went on all the time.
    expect(beaten.length).toBeGreaterThanOrEqual(5);
    expect(beaten.every((size, index) => index === 0 || size > (beaten[index - 1] ?? 0))).toBe(true);
    const ends = events.flatMap((event) => (event.type === 'activity.ended' ? [event.ending] : []));
    expect(ends).toEqual(['stopped']);
    expect(events.at(-1), story).toMatchObject({ type: 'turn.completed' });
  } finally {
    stand.stop();
    await rm(workdir, { recursive: true, force: true });
  }
});

const LONG = 'touch began; sleep 12; touch done';
const exec = (script: string): StubPart => ({ tool: 'exec', script });
const inBackground = `const r = await tools.exec_command(${JSON.stringify({ cmd: LONG, yield_time_ms: 500 })})`;
/** The ways in which a model of Codex can wait for a command. */
const WAITS: Record<string, StubPart[]> = {
  'for a command': [
    exec(`await tools.exec_command(${JSON.stringify({ cmd: LONG, yield_time_ms: 30_000 })})`),
  ],
  'for the output of an earlier command': [
    exec(`${inBackground}; store('id', r.session_id)`),
    exec(`await tools.write_stdin({ session_id: load('id'), chars: '', yield_time_ms: 30000 })`),
  ],
  'with the tool for waiting': [
    exec(`// @exec: {"yield_time_ms": 500}\nawait tools.exec_command(${JSON.stringify({ cmd: LONG })})`),
    { tool: 'wait', args: { cell_id: '1', yield_time_ms: 30_000 } },
  ],
};
it.each(Object.keys(WAITS))('codex: a message breaks off a wait %s', async (way) => {
  const plan = [...(WAITS[way] ?? [])];
  const steps = plan.length;
  const workdir = await mkdtemp(join(homedir(), 'background-'));
  const made = (name: string) => existsSync(join(workdir, name));
  const text = 'and the tests?';
  let asked = 0;
  /** When the model was asked with the message, whether the command still ran. */
  let early: boolean | undefined;
  const model = new ModelStub('openai', (sent) => {
    asked++;
    if (sent.includes(text)) early ??= !made('done');
    return [plan.shift() ?? { text: 'end' }];
  });
  const url = await model.start();
  const adapter = createCodexHarness({ command: ['codex', '-c', `openai_base_url="${url}/v1"`] });
  const input = {
    ...{ turnId: 'turn', input: 'go', restore: null, harnessSessionId: null, gatewayUrl: null },
    ...{ ...choice('auto'), secretEnv: { OPENAI_API_KEY: KEY }, workdir },
  };
  const control = createTurnControl();
  AbortSignal.timeout(60_000).addEventListener('abort', () => {
    control.interrupt();
  });
  try {
    await adapter.prepare(input);
    const sending = (async () => {
      while (asked < steps || !made('began')) await sleep(100);
      // Until it waits.
      await sleep(1_000);
      control.sendMessage({ id: crypto.randomUUID(), text });
    })();
    for await (const event of adapter.run(input, control)) HarnessEvent.parse(event);
    await sending;
    expect(early).toBe(true);
    // Nothing ended the command.
    expect(made('done')).toBe(true);
  } finally {
    model.stop();
    await rm(workdir, { recursive: true, force: true });
  }
});

it.each(['claude-code', 'codex'])(
  '%s: a message that cannot wait is read beside what the agent waits for, and a stop ends that',
  async (kind) => {
    const stand = await STANDS[kind]?.();
    if (!stand) throw new Error(kind);
    const workdir = await mkdtemp(join(homedir(), 'background-'));
    const input = {
      ...{ turnId: 'turn', input: 'go', restore: null, harnessSessionId: null, gatewayUrl: null },
      ...{ ...choice('auto'), secretEnv: stand.secretEnv, workdir },
    };
    const made = (name: string) => existsSync(join(workdir, name));
    const until = async (name: string) => {
      for (let tries = 0; tries < 150 && !made(name); tries++) await sleep(100);
      expect(made(name), name).toBe(true);
    };
    const events: HarnessEvent[] = [];
    /** When the agent had the message, whether what it waited for was still running. */
    let tookEarly = false;
    let stops = 0;
    try {
      await stand.adapter.prepare(input);
      stand.plan({ run: 'touch first-began; sleep 6; touch first-done' });
      const control = createTurnControl();
      AbortSignal.timeout(60_000).addEventListener('abort', () => {
        control.interrupt();
      });
      for await (const event of stand.adapter.run(input, control)) {
        events.push(HarnessEvent.parse(event));
        if (event.type === 'tool.requested' && JSON.stringify(event.args).includes('first-began')) {
          void until('first-began').then(() => {
            control.sendMessage({ id: crypto.randomUUID(), text: 'now' });
          });
        }
        if (event.type === 'message.taken' && stops === 0) tookEarly = !made('first-done');
        if (event.type === 'tool.requested' && JSON.stringify(event.args).includes('second-began')) {
          void until('second-began').then(() => {
            control.pause();
          });
        }
        if (event.type !== 'agent.state' || event.state !== 'waiting' || stops > 0) continue;
        if (!made('first-done')) {
          stops++;
          stand.plan({ run: 'touch second-began; sleep 6; touch second-done' });
          control.sendMessage({ id: crypto.randomUUID(), text: 'again', choice: choice('auto') });
        }
      }
      const story = JSON.stringify(events.filter(({ type }) => type !== 'usage.reported'));
      expect(tookEarly, story).toBe(true);
      // The one went on, and the other did not.
      await until('first-done');
      await sleep(7_000);
      expect(made('second-began'), story).toBe(true);
      expect(made('second-done'), story).toBe(false);
    } finally {
      stand.stop();
      await rm(workdir, { recursive: true, force: true });
    }
  },
);

it.each(['background_command', 'subagent'] as const)(
  'antigravity: a subagent goes on as long as the command that it waits for, and a stop of the %s ends both',
  async (stopped) => {
    const model = new GeminiStub();
    const call = (name: string, args: object) => [{ functionCall: { name, args } }];
    const agent = { TypeName: 'self', Role: 'Reader', Prompt: 'Run it.', Workspace: 'inherit' };
    const question = { question: 'Which colour?', options: ['Red', 'Blue'], is_multi_select: false };
    model.replies = [
      call('invoke_subagent', agent),
      [{ text: 'started' }],
      // It ends its prompt with a question, whatever still runs.
      call('ask_question', { questions: [question] }),
    ];
    model.agentReplies = [
      call('run_command', { CommandLine: 'sleep 97', WaitMsBeforeAsync: 500, toolSummary: 'test' }),
      [{ text: 'Waiting for it.' }],
    ];
    const secretEnv = { GEMINI_API_KEY: KEY, GOOGLE_GEMINI_BASE_URL: await model.start() };
    const workdir = await mkdtemp(join(homedir(), 'background-'));
    const input = {
      ...{ turnId: 'turn', input: 'go', restore: null, harnessSessionId: null, gatewayUrl: null },
      ...{ ...choice('auto'), secretEnv, workdir },
    };
    const adapter = createAntigravityHarness();
    const told: string[] = [];
    const ids: Partial<Record<string, string>> = {};
    try {
      await adapter.prepare(input);
      const control = createTurnControl();
      AbortSignal.timeout(60_000).addEventListener('abort', () => {
        control.interrupt();
      });
      for await (const event of adapter.run(input, control)) {
        if (event.type === 'activity.started') {
          told.push(`+ ${event.activity.kind}`);
          ids[event.activity.kind] = event.activity.id;
          if (event.activity.kind === 'background_command') {
            void sleep(2_000).then(() => {
              control.sendMessage({ id: crypto.randomUUID(), text: 'ask me' });
            });
          }
        }
        if (event.type === 'question.asked') {
          void sleep(4_000).then(() => {
            told.push('stop');
            control.stopActivity(ids[stopped] ?? '');
          });
        }
        if (event.type === 'activity.ended') told.push(`- ${event.status}/${event.ending}`);
        if (event.type === 'turn.completed' || event.type === 'turn.failed') told.push(event.type);
      }
      expect(told).toEqual([
        '+ subagent',
        '+ background_command',
        'stop',
        '- cancelled/stopped',
        '- cancelled/stopped',
        'turn.completed',
      ]);
    } finally {
      model.stop();
      await rm(workdir, { recursive: true, force: true });
    }
  },
);
