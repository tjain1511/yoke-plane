import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessEvent, HarnessKind, HarnessModel, type ToolRule } from '@yoke/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanEnv,
  createTurnControl,
  getHarnessAdapter,
  registeredHarnessKinds,
  toolEffect,
  TurnInterruptedError,
  UnknownHarnessError,
  type TurnControl,
  type TurnInput,
} from './index.ts';
import { factsFrom } from './fake/script.ts';

const turnId = '0193f3a0-0000-7000-8000-000000000001';
let workdir: string;
beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'yoke-harness-'));
});
afterEach(async () => {
  await rm(workdir, { recursive: true, force: true });
});

async function runTurn(
  input: string,
  options: Partial<TurnInput> = {},
  onEvent: (event: HarnessEvent, control: TurnControl) => void = () => undefined,
): Promise<HarnessEvent[]> {
  const turn: TurnInput = {
    turnId,
    input,
    restore: null,
    harnessSessionId: null,
    toolRules: [],
    gatewayUrl: null,
    secretEnv: {},
    model: null,
    reasoningEffort: null,
    permissionMode: 'ask',
    workdir,
    ...options,
  };
  const adapter = getHarnessAdapter('fake');
  const control = createTurnControl();
  await adapter.prepare(turn);
  const events: HarnessEvent[] = [];
  for await (const event of adapter.run(turn, control)) {
    events.push(HarnessEvent.parse(event));
    onEvent(event, control);
  }
  return events;
}
const replies = (events: HarnessEvent[]) =>
  events.flatMap((e) => (e.type === 'message.completed' ? [e.text] : []));

describe('registry', () => {
  it('has an adapter for every harness and fails with a typed error for others', () => {
    expect(registeredHarnessKinds()).toEqual(HarnessKind.options);
    for (const kind of HarnessKind.options) expect(getHarnessAdapter(kind).kind).toBe(kind);
    expect(() => getHarnessAdapter('other')).toThrow(UnknownHarnessError);
  });

  it.each(HarnessKind.options)('%s lists models that can be asked for', (kind) => {
    const { models } = getHarnessAdapter(kind).models();
    expect(models.map((model) => HarnessModel.parse(model))).toEqual(models);
    expect(new Set(models.map(({ id }) => id)).size).toBe(models.length);
    expect(models.filter(({ isDefault }) => isDefault).length).toBeLessThanOrEqual(1);
  });
});

describe('images', () => {
  it('are described by the fake harness from the files it was given', async () => {
    const image = async (name: string, content: string) => {
      const path = join(workdir, name);
      await writeFile(path, content);
      return { path, name, mediaType: 'image/png' as const, bytes: content.length };
    };
    const images = [await image('a.png', 'one'), await image('b.png', 'three')];
    const both = 'Images: 2 (image/png 3 bytes 7692c3ad; image/png 5 bytes 8b5b9db0)';
    expect(replies(await runTurn('/images', { images }))).toEqual([both]);
    // A message may have nothing but images.
    expect(replies(await runTurn('', { images }))).toEqual([both]);
    expect(replies(await runTurn('look at this', { images }))).toEqual(['Echo: look at this']);
    expect(replies(await runTurn('/images'))).toEqual(['Images: none']);
  });

  it('are taken by the harnesses that were seen to take them', () => {
    const taking = HarnessKind.options.filter((kind) => getHarnessAdapter(kind).capabilities().images);
    expect(taking).toEqual(['fake', 'claude-code', 'codex', 'antigravity']);
  });
});

describe('a command of the fake harness', () => {
  it('runs where the turn works, when the rules allow it', async () => {
    const toolRules: ToolRule[] = [{ server: 'fake', tool: 'shell', effect: 'allow' }];
    const run = (input: string) => runTurn(input, { toolRules, toolPath: ['/first/bin'] });
    expect(replies(await run('/shell echo hello > said.txt; ls'))).toEqual([
      expect.stringContaining('said.txt'),
    ]);
    expect(replies(await run('/shell echo "$PATH"'))[0]).toMatch(/^\/first\/bin:/);
    expect(replies(await run('/shell echo no >&2; exit 3'))).toEqual(['no\nexit code 3']);
    expect(replies(await runTurn('/shell ls'))).toEqual(['fake/shell was not run: denied by policy']);
  });
});

describe('cleanEnv', () => {
  it('keeps PATH, HOME and declared variables only', () => {
    const base = { PATH: '/bin', HOME: '/home/node', YOKE_RUNTIME_TOKEN: 'secret', EMPTY: undefined };
    expect(cleanEnv(base, { API_KEY: 'k' })).toEqual({ PATH: '/bin', HOME: '/home/node', API_KEY: 'k' });
    expect(cleanEnv({}, {})).toEqual({});
  });
});

describe('toolEffect', () => {
  const rule = (server: string, tool: string, effect: ToolRule['effect']): ToolRule => ({
    server,
    tool,
    effect,
  });
  it('prefers the most specific rule, then the strictest, and denies by default', () => {
    const rules = [
      rule('*', '*', 'ask'),
      rule('github', '*', 'deny'),
      rule('github', 'read', 'allow'),
      rule('jira', 'x', 'allow'),
      rule('jira', 'x', 'deny'),
    ];
    expect(toolEffect(rules, 'github', 'read')).toBe('allow');
    expect(toolEffect(rules, 'github', 'write')).toBe('deny');
    expect(toolEffect(rules, 'slack', 'post')).toBe('ask');
    expect(toolEffect(rules, 'jira', 'x')).toBe('deny');
    expect(toolEffect([], 'github', 'read')).toBe('deny');
  });
});

describe('turn control', () => {
  it('keeps an early decision, ignores repeats and rejects waits on interrupt', async () => {
    const control = createTurnControl();
    control.resolveApproval('a', 'allow');
    control.resolveApproval('a', 'deny');
    await expect(control.waitForApproval('a')).resolves.toBe('allow');
    const waiting = control.waitForApproval('b');
    control.interrupt();
    await expect(waiting).rejects.toThrow(TurnInterruptedError);
    await expect(control.waitForApproval('c')).rejects.toThrow(TurnInterruptedError);
  });
});

const USED = {
  model: 'fake-standard',
  inputTokens: 1_000,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 200,
  reasoningTokens: 50,
  reportedCostMicros: null,
};

describe('fake harness', () => {
  it('writes files, also into the directory for outputs, and runs git', async () => {
    const env = { YOKE_OUTPUTS: join(workdir, 'outputs') };
    const script = [
      '/git init --quiet',
      '/write a.txt one',
      '/write $YOKE_OUTPUTS/report.md two words',
      '/read outputs/report.md',
      '/git add a.txt',
      '/git -c user.name=Fake -c user.email=fake@example.test commit --quiet -m "First one"',
      '/git switch nowhere',
    ];
    const answers = replies(await runTurn(script.join('\n'), { env }));
    expect(answers.slice(0, 6)).toEqual([
      ...['Ran git init', 'Wrote a.txt', 'Wrote $YOKE_OUTPUTS/report.md', 'two words'],
      ...['Ran git add', 'Ran git commit'],
    ]);
    expect(answers[6]).toMatch(/^git failed: /);
  });

  it('streams an echo, and gives the same events for the same input', async () => {
    const events = await runTurn('hello big world');
    expect(events).toEqual([
      { type: 'session.started', harnessSessionId: `fake-${turnId}` },
      { type: 'message.delta', text: 'Echo:' },
      { type: 'message.delta', text: ' hello' },
      { type: 'message.delta', text: ' big' },
      { type: 'message.delta', text: ' world' },
      { type: 'message.completed', text: 'Echo: hello big world', final: true },
      { type: 'turn.completed', ok: true, denied: [], modelUsage: [USED] },
    ]);
    expect(await runTurn('hello big world')).toEqual(events);
  });

  it('continues a session without starting a new one', async () => {
    const events = await runTurn('hi', { harnessSessionId: 'h-1' });
    expect(events.some((e) => e.type === 'session.started')).toBe(false);
  });

  it('changes the model within a session, which keeps what it knows', async () => {
    const first = await runTurn('/remember colour=teal\n/model');
    expect(replies(first)).toEqual(['Remembered colour', 'Model: default, effort: default']);
    expect(first.some(({ type }) => type === 'model.reported')).toBe(false);
    const second = await runTurn('/model\n/recall colour', {
      harnessSessionId: `fake-${turnId}`,
      ...{ model: 'fake-deep', reasoningEffort: 'max' },
    });
    expect(second[0]).toEqual({ type: 'model.reported', model: 'fake-deep' });
    expect(replies(second)).toEqual(['Model: fake-deep, effort: max', 'teal']);
    expect(replies(await runTurn('/model now'))).toEqual([]);
  });

  it('applies tool rules and lists what was denied', async () => {
    const toolRules: ToolRule[] = [
      { server: 'github', tool: 'read', effect: 'allow' },
      { server: 'github', tool: 'write', effect: 'ask' },
      { server: 'github', tool: 'merge', effect: 'ask' },
      { server: 'shell', tool: '*', effect: 'deny' },
    ];
    const input = [
      '/tool github read {"id": 1}',
      '/tool github write {"a":[2]}',
      '/tool github merge',
      '/tool shell run {}',
      '/tool other thing {}',
    ].join('\n');
    const asked: string[] = [];
    const events = await runTurn(input, { toolRules }, (event, control) => {
      if (event.type !== 'approval.required') return;
      asked.push(event.tool);
      control.resolveApproval(event.approvalId, event.tool === 'write' ? 'allow' : 'deny');
    });
    expect(asked).toEqual(['write', 'merge']);
    expect(events.filter((e) => e.type === 'tool.completed')).toEqual([
      { type: 'tool.completed', callId: 'call-1', ok: true, text: 'github:read:{"id":1}' },
      { type: 'tool.completed', callId: 'call-2', ok: true, text: 'github:write:{"a":[2]}' },
      { type: 'tool.completed', callId: 'call-3', ok: false, error: 'declined by user' },
      { type: 'tool.completed', callId: 'call-4', ok: false, error: 'denied by policy' },
      { type: 'tool.completed', callId: 'call-5', ok: false, error: 'denied by policy' },
    ]);
    expect(events.at(-1)).toEqual({
      type: 'turn.completed',
      ok: true,
      denied: ['github/merge', 'shell/run', 'other/thing'],
      modelUsage: [USED],
    });
    expect(events.flatMap((e) => (e.type === 'message.completed' ? [e.final] : []))).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
  });

  it('asks, runs or refuses by its mode, and leaves the tools of the gateway to the gateway', async () => {
    const input = '/tool shell read {}\n/tool shell write {}\n/tool yoke docs__write {}\n/mode';
    const outcome = async (permissionMode: TurnInput['permissionMode'], effect: ToolRule['effect']) => {
      const asked: string[] = [];
      const toolRules = [
        { server: '*', tool: '*', effect },
        { server: 'yoke', tool: '*', effect: 'allow' } as const,
      ];
      const events = await runTurn(input, { permissionMode, toolRules }, (event, control) => {
        if (event.type !== 'approval.required') return;
        asked.push(event.tool);
        control.resolveApproval(event.approvalId, 'allow');
      });
      const ran = events.flatMap((event) => (event.type === 'tool.completed' ? [event.ok] : []));
      return { asked, ran, said: replies(events).at(-1) };
    };
    const all = [true, true, true];
    expect(await outcome('auto', 'allow')).toEqual({ asked: [], ran: all, said: 'Mode: auto' });
    expect(await outcome('ask', 'ask')).toEqual({ asked: ['read', 'write'], ran: all, said: 'Mode: ask' });
    const planned = { ran: [true, false, true], said: 'Mode: plan' };
    expect(await outcome('plan', 'allow')).toEqual({ ...planned, asked: [] });
    expect(await outcome('plan', 'ask')).toEqual({ ...planned, asked: ['read'] });
  });

  it('ends an interrupted turn promptly, while slow and while waiting for approval', async () => {
    const started = Date.now();
    const slow = await runTurn('/slow 30', {}, (event, control) => {
      if (event.type === 'message.delta') control.interrupt();
    });
    expect(slow.at(-1)).toEqual({ type: 'turn.failed', error: 'interrupted' });
    const waiting = await runTurn(
      '/tool a b {}',
      { toolRules: [{ server: 'a', tool: 'b', effect: 'ask' }] },
      (event, control) => {
        if (event.type === 'approval.required') control.interrupt();
      },
    );
    expect(waiting.at(-1)).toEqual({ type: 'turn.failed', error: 'interrupted' });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('runs subagents and commands next to its answer, and ends when they are done', async () => {
    const agent = {
      title: 'Find callers',
      do: [{ wait: 0.05 }, { server: 'yoke', tool: 'read_file', args: { path: 'a' } }, 'Found 3'],
    };
    const input = [
      `/agent ${JSON.stringify(agent)}`,
      `/background ${JSON.stringify({ command: 'pnpm test', seconds: 0.3, exit: 2 })}`,
      'started',
    ].join('\n');
    const toolRules: ToolRule[] = [{ server: '*', tool: '*', effect: 'allow' }];
    const events = await runTurn(input, { toolRules });
    const started = events.flatMap((e) => (e.type === 'activity.started' ? [e.activity] : []));
    expect(started).toMatchObject([
      { id: 'agent-1', kind: 'subagent', title: 'Find callers', callId: 'call-1', stoppable: true },
      { id: 'command-2', kind: 'background_command', detail: 'pnpm test', callId: 'call-2' },
    ]);
    const at = (test: (event: HarnessEvent) => boolean) => events.findIndex(test);
    const answered = at((e) => e.type === 'message.completed' && e.final);
    expect(events[answered]).toMatchObject({ text: 'Echo: started' });
    expect(events[answered + 1]).toEqual({ type: 'agent.state', state: 'waiting' });
    // The subagent's own call says whose it is.
    expect(events[at((e) => e.type === 'tool.requested' && e.activityId === 'agent-1')]).toMatchObject({
      tool: 'read_file',
    });
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'activity.ended', activityId: 'agent-1', result: 'Found 3' }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ activityId: 'command-2', status: 'failed', exitCode: 2 }),
    );
    expect(events).toContainEqual(expect.objectContaining({ type: 'activity.output', tail: 'line 1\n' }));
    // It hears of the subagent, and answers again.
    expect(replies(events).at(-1)).toBe('Find callers is done: Found 3');
    expect(events.at(-1)?.type).toBe('turn.completed');
  });

  it('lets one activity be stopped, and a waiting message end what only runs', async () => {
    const forever = (command: string) => `/background ${JSON.stringify({ command, seconds: 600 })}`;
    const stopped = await runTurn(forever('a'), {}, (event, control) => {
      if (event.type === 'agent.state') control.stopActivity('command-1');
    });
    const end = (events: HarnessEvent[]) => events.find((e) => e.type === 'activity.ended');
    expect(end(stopped)).toMatchObject({ status: 'cancelled', ending: 'stopped' });
    const finished = await runTurn(forever('b'), {}, (event, control) => {
      if (event.type === 'agent.state') control.finishSoon();
    });
    expect(end(finished)).toMatchObject({ status: 'cancelled', ending: 'next_message' });
    const limited = await runTurn(forever('c'), { backgroundMs: 30 });
    expect(end(limited)).toMatchObject({ status: 'cancelled', ending: 'time_limit' });
    for (const events of [stopped, finished, limited]) expect(events.at(-1)?.type).toBe('turn.completed');
  });

  it('asks for a subagent, and ends it with an interrupted turn', async () => {
    const agent = { title: 'Asks', do: [{ server: 'github', tool: 'write' }, 'wrote it'] };
    const toolRules: ToolRule[] = [{ server: '*', tool: '*', effect: 'ask' }];
    const input = `/agent ${JSON.stringify(agent)}`;
    const answered = await runTurn(input, { toolRules }, (event, control) => {
      if (event.type !== 'approval.required') return;
      expect(event.activityId).toBe('agent-1');
      control.resolveApproval(event.approvalId, 'allow');
    });
    expect(answered).toContainEqual(expect.objectContaining({ type: 'activity.message', text: 'wrote it' }));
    const interrupted = await runTurn(input, { toolRules }, (event, control) => {
      if (event.type === 'approval.required') control.interrupt();
    });
    expect(interrupted.at(-1)).toEqual({ type: 'turn.failed', error: 'interrupted' });
  });

  it('fails on request and on an invalid directive', async () => {
    expect((await runTurn('/fail out of cheese\nnot reached')).slice(1)).toEqual([
      { type: 'turn.failed', error: 'out of cheese', modelUsage: [USED] },
    ]);
    expect((await runTurn('/tool github read {oops')).at(-1)).toEqual({
      type: 'turn.failed',
      error: 'invalid directive: /tool github read {oops',
    });
    expect(replies(await runTurn('/unknown thing'))).toEqual(['Echo: /unknown thing']);
  });

  it('uses the same tokens every time, and as many as it is told', async () => {
    const used = async (...args: Parameters<typeof runTurn>) => {
      const end = (await runTurn(...args)).at(-1);
      return end?.type === 'turn.completed' ? end.modelUsage : undefined;
    };
    expect(await used('hi', { harnessSessionId: 'h', model: 'fake-deep' })).toEqual([
      { ...USED, model: 'fake-deep', cacheReadTokens: 4_000, reportedCostMicros: 12_500 },
    ]);
    expect(await used('/usage 7 3')).toEqual([{ ...USED, inputTokens: 7, outputTokens: 3 }]);
    expect(await used('/using 7 3')).toEqual([{ ...USED, inputTokens: 7, outputTokens: 3 }]);
  });

  it('says on the way what it used, and nothing about it when it is interrupted', async () => {
    const events = await runTurn('/using 7 3\n/slow 30', {}, (event, control) => {
      if (event.type === 'message.delta' && event.text.includes('tick')) control.interrupt();
    });
    expect(events.filter(({ type }) => type === 'usage.reported')).toEqual([
      { type: 'usage.reported', modelUsage: [{ ...USED, inputTokens: 7, outputTokens: 3 }] },
    ]);
    expect(events.at(-1)).toEqual({ type: 'turn.failed', error: 'interrupted' });
  });

  it('reports the limits it is told, and ends a turn with one', async () => {
    const reported = (events: HarnessEvent[]) =>
      events.flatMap((event) => (event.type === 'limits.reported' ? [event.limits] : []));
    const told = await runTurn('/limits 42 7');
    expect(reported(told)).toMatchObject([
      {
        plan: 'fake-plus',
        windows: [
          { id: 'five_hour', usedPercent: 42 },
          { id: 'seven_day', usedPercent: 7 },
        ],
      },
    ]);
    const ended = await runTurn('/limit');
    expect(reported(ended)).toMatchObject([{ windows: [{ id: 'five_hour', usedPercent: 100 }] }]);
    expect(ended.at(-1)).toMatchObject({ type: 'turn.failed', limit: { window: 'five_hour', minutes: 300 } });
  });

  it('remembers within its own session only', async () => {
    await runTurn('/remember color=dark blue', { harnessSessionId: 'h-1' });
    expect(replies(await runTurn('/recall color', { harnessSessionId: 'h-1' }))).toEqual(['dark blue']);
    expect(replies(await runTurn('/recall color', { harnessSessionId: 'h-2' }))).toEqual(['UNKNOWN']);
  });

  it('reads facts from the restore text and keeps them for later turns', async () => {
    const restore = { text: 'User: /remember color=dark blue\nAssistant: size=9.', omittedMessages: 0 };
    expect(replies(await runTurn('/recall color\n/recall size\n/recall other', { restore }))).toEqual([
      'dark blue',
      '9',
      'UNKNOWN',
    ]);
    const next = await runTurn('/recall color', { harnessSessionId: `fake-${turnId}` });
    expect(replies(next)).toEqual(['dark blue']);
    expect(factsFrom('a=1 b=2, then a=3')).toEqual({ a: '3', b: '2' });
  });

  it('shows the restore text it was given, and only in the turn that brought it', async () => {
    const restore = { text: 'Summary\n\nUser: hi', omittedMessages: 3 };
    expect(replies(await runTurn('/restored', { restore }))).toEqual([restore.text]);
    expect(replies(await runTurn('/restored'))).toEqual(['nothing restored']);
  });

  it('reports whether a secret is set, never its value', async () => {
    const events = await runTurn('/env TOKEN\n/env OTHER', { secretEnv: { TOKEN: 'synthetic-value' } });
    expect(replies(events)).toEqual(['set', 'unset']);
    expect(JSON.stringify(events)).not.toContain('synthetic-value');
  });
});
