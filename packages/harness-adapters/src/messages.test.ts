import type { HarnessEvent } from '@yoke/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import type { LateMessage, TurnControl } from './control.ts';
import { createAntigravityHarness, createClaudeCodeHarness, createCodexHarness } from './index.ts';
import { FixtureRunner, rule, type CreateHarness, type FixtureOptions } from './testing/run-fixture.ts';

// What the real CLIs do with messages, stops and questions while a turn runs. The steps are what they said to a
// stand-in model, reduced to what the adapter reads.

const runner = new FixtureRunner();
afterEach(() => runner.cleanUp());

const SECRETS = {
  CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-claude-token-value',
  OPENAI_API_KEY: 'synthetic-openai-key',
  YOKE_AGY_TOKEN: JSON.stringify({ token: { access_token: 'synthetic-google-token-value' } }),
};
async function run(create: CreateHarness, options: FixtureOptions) {
  const [name] = Object.entries({
    CLAUDE_CODE_OAUTH_TOKEN: createClaudeCodeHarness,
    OPENAI_API_KEY: createCodexHarness,
    YOKE_AGY_TOKEN: createAntigravityHarness,
  } as const).find(([, one]) => one === create) ?? ['OPENAI_API_KEY'];
  const secretEnv = { [name]: SECRETS[name as keyof typeof SECRETS] };
  const result = await runner.run(create, {
    ...{ secretEnv, toolRules: [rule('*', '*', 'allow')], ...options },
    harness: { followUpMs: 200, exitGraceMs: 200 },
  });
  expect(result.cli.mismatch ?? null).toBeNull();
  return result.events;
}

const story = (events: HarnessEvent[]): string[] =>
  events.flatMap((event) => {
    switch (event.type) {
      case 'activity.started':
        return [`+ ${event.activity.title}`];
      case 'activity.ended':
        return [`- ${event.status}/${event.ending}`];
      case 'agent.state':
        return [event.stopped ? `${event.state}, stopped` : event.state];
      case 'message.completed':
        return [event.text];
      case 'message.taken':
        return [`took ${event.messageId}`];
      case 'question.asked':
      case 'approval.required':
        return [`asks ${(event.questions ?? []).map(({ question }) => question).join()}`];
      case 'turn.completed':
      case 'turn.failed':
        return [event.type];
      default:
        return [];
    }
  });
const on =
  (is: (event: HarnessEvent) => boolean, act: (control: TurnControl) => void) =>
  (event: HarnessEvent, control: TurnControl) => {
    if (is(event)) act(control);
  };
const waits = (event: HarnessEvent) => event.type === 'agent.state' && event.state === 'waiting';
const message = { id: '00000000-0000-4000-8000-00000000000a', text: 'And the tests?' };
/** A repeat changes nothing. */
const send = (control: TurnControl) => {
  control.sendMessage(message);
  control.sendMessage(message);
};

const other: LateMessage & Required<Pick<LateMessage, 'choice'>> = {
  ...message,
  choice: {
    ...{ model: 'large', reasoningEffort: 'high', permissionMode: 'plan' },
    toolRules: [rule('*', '*', 'ask')],
  },
};
const waitsOnce = () => {
  let waited = false;
  return (event: HarnessEvent) => {
    const first = waits(event) && !waited;
    waited ||= first;
    return first;
  };
};

describe('claude-code', () => {
  const init = { out: { type: 'system', subtype: 'init', session_id: 's1' } };
  const says = (text: string) => ({
    out: {
      type: 'assistant',
      parent_tool_use_id: null,
      message: { id: text, content: [{ type: 'text', text }] },
    },
  });
  const begins = (text: string) => ({
    out: {
      ...{ type: 'stream_event', parent_tool_use_id: null },
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    },
  });
  const calls = (id: string, name: string, input: object) => ({
    out: {
      type: 'assistant',
      parent_tool_use_id: null,
      message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name, input }] },
    },
  });
  const result = (subtype = 'success', text = '') => ({
    out: { type: 'result', subtype, is_error: subtype !== 'success', result: text, usage: {} },
  });
  /** What it says to the end of something in the background. */
  const resultOf = (runId: string, text: string) => ({
    out: { ...result('success', text).out, num_turns: 1, origin: { kind: 'task-notification', runId } },
  });
  const lifecycle = (state: string) => ({
    out: { type: 'command_lifecycle', command_uuid: message.id, state },
  });
  const task = { task_id: 'b1', tool_use_id: 't1' };
  const server = [
    calls('t1', 'Bash', { command: 'sleep 60', description: 'server', run_in_background: true }),
    {
      out: {
        ...{ type: 'system', subtype: 'task_started', ...task, description: 'server' },
        ...{ is_backgrounded: true, task_type: 'local_bash' },
      },
    },
  ];
  const serverEnds = {
    out: {
      type: 'system',
      subtype: 'task_notification',
      ...task,
      status: 'stopped',
      output_file: '',
      summary: '',
    },
  };
  const asked = {
    questions: [
      { question: 'Which colour?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }] },
      { question: 'Which sizes?', multiSelect: true, options: [{ label: 'S' }, { label: 'L' }] },
    ],
  };
  const permission = {
    out: {
      ...{ type: 'control_request', request_id: 'r1' },
      request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', tool_use_id: 't2', input: asked },
    },
  };

  it('takes a message after the step that it is at, and ends only when it did', async () => {
    const events = await run(createClaudeCodeHarness, {
      transcript: [
        { in: { type: 'user' } },
        init,
        begins('Looking.'),
        { in: { type: 'user', uuid: message.id, message: { role: 'user', content: message.text } } },
        lifecycle('queued'),
        // It had just answered.
        result('success', 'Looking.'),
        { quiet: 50 },
        lifecycle('started'),
        says('The tests too.'),
        result('success', 'The tests too.'),
      ],
      onEvent: on((event) => event.type === 'message.delta', send),
    });
    const told = story(events);
    expect(told.filter((line) => line.startsWith('took'))).toHaveLength(1);
    expect(told.slice(-4)).toEqual([`took ${message.id}`, 'working', 'The tests too.', 'turn.completed']);
  });

  it('goes on at once with a message while only a command runs', async () => {
    const events = await run(createClaudeCodeHarness, {
      transcript: [
        { in: { type: 'user' } },
        init,
        ...server,
        says('Started.'),
        result('success', 'Started.'),
        { in: { type: 'user', uuid: message.id } },
        lifecycle('started'),
        says('The tests too.'),
        result('success', 'The tests too.'),
        serverEnds,
      ],
      onEvent: on((event) => event.type === 'message.completed' && event.text === 'Started.', send),
    });
    expect(story(events)).toContain(`took ${message.id}`);
    expect(story(events)).toContain('The tests too.');
    expect(events.at(-1)?.type).toBe('turn.completed');
  });

  const longCall = [
    calls('t3', 'Bash', { command: 'make', description: 'Build' }),
    {
      out: {
        ...{ type: 'system', subtype: 'task_started', task_id: 'b3', tool_use_id: 't3' },
        ...{ description: 'Build', is_backgrounded: false, task_type: 'local_bash' },
      },
    },
  ];
  const release = {
    in: { type: 'control_request', request: { subtype: 'background_tasks', tool_use_id: 't3' } },
  };
  const released = [
    {
      out: {
        ...{ type: 'system', subtype: 'task_updated', task_id: 'b3' },
        patch: { is_backgrounded: true },
      },
    },
    lifecycle('started'),
    says('The tests too.'),
    result('success', 'The tests too.'),
    { quiet: 50 },
    {
      out: {
        ...{ type: 'system', subtype: 'task_notification', task_id: 'b3', run_id: 'r3' },
        ...{ tool_use_id: 't3', status: 'completed', summary: 'Background command completed (exit code 0)' },
      },
    },
    says('Built.'),
    resultOf('r3', 'Built.'),
  ];
  const beside = [
    '+ Build',
    `took ${message.id}`,
    'The tests too.',
    'waiting',
    '- completed/finished',
    'working',
    'Built.',
    'turn.completed',
  ];

  it('lets a command go on alone when a message comes that is for the work at hand', async () => {
    const events = await run(createClaudeCodeHarness, {
      transcript: [
        { in: { type: 'user' } },
        init,
        ...longCall,
        begins('.'),
        { in: { type: 'user', uuid: message.id } },
        release,
        ...released,
      ],
      onEvent: on((event) => event.type === 'message.delta', send),
    });
    expect(story(events).slice(-beside.length)).toEqual(beside);
  });

  it('does so too when the command is new and only then said to run', async () => {
    const events = await run(createClaudeCodeHarness, {
      transcript: [
        { in: { type: 'user' } },
        init,
        begins('.'),
        { in: { type: 'user', uuid: message.id } },
        ...longCall,
        release,
        ...released,
      ],
      onEvent: on((event) => event.type === 'message.delta', send),
    });
    expect(story(events).slice(-beside.length)).toEqual(beside);
  });

  it('says when Claude Code ended a command at its time limit, and hears what the agent says to that', async () => {
    const summary = 'Background command "server" was stopped after reaching its background time limit';
    const events = await run(createClaudeCodeHarness, {
      transcript: [
        { in: { type: 'user' } },
        init,
        ...server,
        result('success', 'Started.'),
        { out: { type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { status: 'killed' } } },
        { out: { ...serverEnds.out, run_id: 'r1', summary } },
        { quiet: 50 },
        says('I start it again.'),
        resultOf('r1', 'I start it again.'),
      ],
    });
    expect(story(events).slice(-4)).toEqual([
      '- cancelled/time_limit',
      'working',
      'I start it again.',
      'turn.completed',
    ]);
  });

  const change = (subtype: string, more: object) => ({
    in: { type: 'control_request', request: { subtype, ...more } },
  });

  it('goes on with another model and mode, next to the same command', async () => {
    const call = { tool_name: 'Write', tool_use_id: 't2', input: { file_path: '/tmp/x' } };
    const events = await run(createClaudeCodeHarness, {
      permissionMode: 'auto',
      transcript: [
        { in: { type: 'user' } },
        init,
        ...server,
        result('success', 'Started.'),
        change('set_model', { model: 'large' }),
        change('apply_flag_settings', { settings: { effortLevel: 'high', disableAllHooks: true } }),
        change('set_permission_mode', { mode: 'plan' }),
        { in: { type: 'user', uuid: message.id } },
        lifecycle('started'),
        {
          out: {
            ...{ type: 'control_request', request_id: 'r2' },
            request: { subtype: 'can_use_tool', ...call },
          },
        },
        // The rules of the turn allowed it.
        { in: { type: 'control_response', response: { response: { behavior: 'deny' } } } },
        result('success', 'Here is a plan.'),
        serverEnds,
      ],
      onEvent: on(waitsOnce(), (control) => {
        control.sendMessage(other);
      }),
    });
    expect(story(events)).toContain('Here is a plan.');
    expect(events.at(-1)?.type).toBe('turn.completed');
  });

  it('leaves the command alone when the agent cannot go on', async () => {
    const events = await run(createClaudeCodeHarness, {
      transcript: [
        { in: { type: 'user' } },
        init,
        ...server,
        result('success', 'Started.'),
        { in: { type: 'user', uuid: message.id } },
        lifecycle('started'),
        result('error_during_execution', 'Overloaded'),
        { quiet: 50 },
        serverEnds,
      ],
      onEvent: on(waitsOnce(), send),
    });
    expect(story(events).slice(-4)).toEqual([
      'The agent could not go on: Overloaded',
      'waiting',
      '- cancelled/stopped',
      'turn.failed',
    ]);
  });

  it('stops the main agent, and leaves what it started alone', async () => {
    const events = await run(createClaudeCodeHarness, {
      transcript: [
        { in: { type: 'user' } },
        init,
        ...server,
        says('Still at it.'),
        {
          in: { type: 'control_request', request: { subtype: 'interrupt', spare_background_tasks: true } },
        },
        result('error_during_execution'),
        { in: { type: 'user', uuid: message.id } },
        lifecycle('started'),
        says('Something else.'),
        result('success', 'Something else.'),
        serverEnds,
      ],
      onEvent: (event, control) => {
        if (event.type === 'activity.started') control.pause();
        if (waits(event) && event.type === 'agent.state' && event.stopped) send(control);
      },
    });
    const told = story(events);
    expect(told).toContain('waiting, stopped');
    expect(told.indexOf('- cancelled/stopped')).toBeGreaterThan(told.indexOf(`took ${message.id}`));
    expect(told.at(-1)).toBe('turn.completed');
  });

  it('asks a person, and has the answers under the words of its questions', async () => {
    const events = await run(createClaudeCodeHarness, {
      transcript: [
        { in: { type: 'user' } },
        init,
        permission,
        {
          in: {
            type: 'control_response',
            response: {
              response: {
                behavior: 'allow',
                updatedInput: { answers: { 'Which colour?': 'Blue', 'Which sizes?': 'S, L' } },
              },
            },
          },
        },
        says('Blue it is.'),
        result('success', 'Blue it is.'),
      ],
      // Nothing that only reads, and nothing that is allowed, is asked about. A question always is.
      permissionMode: 'auto',
      onEvent: (event, control) => {
        if (event.type !== 'approval.required') return;
        expect(event.questions).toMatchObject([
          { id: '1', header: 'Colour', multiple: false },
          { id: '2', header: null, multiple: true, options: [{ label: 'S', description: null }, {}] },
        ]);
        control.resolveApproval(event.approvalId, 'allow', { '1': ['Blue'], '2': ['S', 'L'] });
      },
    });
    expect(story(events)).toEqual(['asks Which colour?,Which sizes?', 'Blue it is.', 'turn.completed']);
  });

  it('goes on without an answer', async () => {
    const events = await run(createClaudeCodeHarness, {
      transcript: [
        { in: { type: 'user' } },
        init,
        permission,
        { in: { type: 'control_response', response: { response: { behavior: 'deny' } } } },
        says('Then red.'),
        result('success', 'Then red.'),
      ],
      decide: 'deny',
    });
    expect(story(events)).toContain('Then red.');
  });
});

describe('codex', () => {
  const threadId = 'main';
  const turn = (id: string, status: string) => ({ id, rootTurnId: id, status, error: null });
  const started = (id: string) => ({
    out: { method: 'turn/started', params: { threadId, turn: turn(id, 'inProgress') } },
  });
  const completed = (id: string, status = 'completed') => ({
    out: { method: 'turn/completed', params: { threadId, turn: turn(id, status) } },
  });
  const item = (phase: string, fields: object, turnId = 'turn-1') => ({
    out: { method: `item/${phase}`, params: { threadId, turnId, item: fields } },
  });
  const says = (text: string, more: object = {}) =>
    item('completed', { type: 'agentMessage', id: `i-${text}`, text, ...more });
  const delta = (text: string) => ({
    out: {
      method: 'item/agentMessage/delta',
      params: { threadId, turnId: 'turn-1', itemId: 'i1', delta: text },
    },
  });
  const begin = [
    { in: { id: 1, method: 'initialize' } },
    { out: { id: 1, result: {} } },
    { in: { method: 'initialized' } },
    { in: { id: 2, method: 'thread/start' } },
    { out: { id: 2, result: { thread: { id: threadId }, model: 'gpt-6.3-astra' } } },
    { in: { id: 3, method: 'turn/start' } },
    { out: { id: 3, result: { turn: turn('turn-1', 'inProgress') } } },
    started('turn-1'),
  ];
  const command = {
    ...{ type: 'commandExecution', id: 'exec-1', command: "/bin/sh -lc 'sleep 60'", cwd: '/tmp' },
    ...{ processId: '7', source: 'unifiedExecStartup' },
  };
  const serverEnds = item('completed', {
    ...command,
    status: 'completed',
    exitCode: 0,
    aggregatedOutput: '',
  });
  const input = [{ type: 'text', text: message.text }];

  it('takes a message after the step that it is at', async () => {
    const events = await run(createCodexHarness, {
      transcript: [
        ...begin,
        delta('Looking.'),
        { in: { id: 4, method: 'turn/steer', params: { threadId, expectedTurnId: 'turn-1', input } } },
        { out: { id: 4, result: { turnId: 'turn-1' } } },
        says('The tests too.'),
        completed('turn-1'),
      ],
      onEvent: on((event) => event.type === 'message.delta', send),
    });
    expect(story(events)).toContain(`took ${message.id}`);
    expect(story(events).slice(-2)).toEqual(['The tests too.', 'turn.completed']);
  });

  it('is stopped while a command goes on, and then does something else', async () => {
    const events = await run(createCodexHarness, {
      transcript: [
        ...begin,
        item('started', { ...command, status: 'inProgress' }),
        says('Still at it.'),
        { in: { id: 4, method: 'turn/interrupt', params: { threadId, turnId: 'turn-1' } } },
        { out: { id: 4, result: {} } },
        completed('turn-1', 'interrupted'),
        { in: { id: 5, method: 'turn/start', params: { threadId, input } } },
        { out: { id: 5, result: { turn: turn('turn-2', 'inProgress') } } },
        started('turn-2'),
        says('Something else.'),
        completed('turn-2'),
        serverEnds,
      ],
      onEvent: (event, control) => {
        if (event.type === 'activity.started') control.pause();
        if (waits(event) && event.type === 'agent.state' && event.stopped) send(control);
      },
    });
    const told = story(events);
    expect(told).toContain('waiting, stopped');
    expect(told).toContain(`took ${message.id}`);
    expect(told).toContain('Something else.');
    expect(told.at(-1)).toBe('turn.completed');
  });

  it('ends with a stop what the agent waited for, and only that', async () => {
    const build = { ...command, id: 'exec-2', command: 'make', processId: '8' };
    const ends = { in: { method: 'thread/backgroundTerminals/terminate', params: { processId: '8' } } };
    const events = await run(createCodexHarness, {
      transcript: [
        ...begin,
        item('started', { ...command, status: 'inProgress' }),
        says('The server runs.'),
        item('started', { ...build, status: 'inProgress' }),
        { in: { id: 4, method: 'turn/interrupt', params: { threadId, turnId: 'turn-1' } } },
        { out: { id: 4, result: {} } },
        completed('turn-1', 'interrupted'),
        ends,
        { quiet: 50 },
        serverEnds,
      ],
      onEvent: on(
        (event) => event.type === 'tool.requested' && event.callId === 'exec-2',
        (control) => {
          control.pause();
        },
      ),
    });
    expect(events).toContainEqual({
      type: 'tool.completed',
      callId: 'exec-2',
      ok: false,
      error: 'stopped',
    });
    expect(story(events).slice(-3)).toEqual(['waiting, stopped', '- completed/finished', 'turn.failed']);
  });

  it('goes on with another model and mode, next to the same command', async () => {
    const settings = { model: 'large', reasoning_effort: 'high', developer_instructions: null };
    const params = {
      ...{ threadId, input, model: 'large', effort: 'high', approvalPolicy: 'untrusted' },
      collaborationMode: { mode: 'plan', settings },
    };
    const events = await run(createCodexHarness, {
      permissionMode: 'auto',
      transcript: [
        ...begin,
        item('started', { ...command, status: 'inProgress' }),
        says('Started.'),
        completed('turn-1'),
        { in: { id: 4, method: 'turn/start', params } },
        { out: { id: 4, result: { turn: turn('turn-2', 'inProgress') } } },
        started('turn-2'),
        says('Here is a plan.'),
        completed('turn-2'),
        serverEnds,
      ],
      onEvent: on(waitsOnce(), (control) => {
        control.sendMessage(other);
      }),
    });
    expect(story(events)).toContain('Here is a plan.');
    expect(events).toContainEqual({ type: 'model.reported', model: 'large' });
    expect(events.at(-1)?.type).toBe('turn.completed');
  });

  it('asks without waiting for the answer', async () => {
    const questions = [{ title: 'Which colour?', options: ['Red', 'Blue'] }];
    const events = await run(createCodexHarness, {
      transcript: [
        ...begin,
        says('Which colour?\n- Red\n- Blue', { delivery: 'async', questions }),
        says('I go on with the rest.'),
        completed('turn-1'),
      ],
    });
    expect(story(events)).toEqual(['asks Which colour?', 'I go on with the rest.', 'turn.completed']);
    expect(events.find((event) => event.type === 'question.asked')?.questions).toMatchObject([
      { id: '1', options: [{ label: 'Red' }, { label: 'Blue' }], multiple: false },
    ]);
  });
});

describe('antigravity', () => {
  const main = '00000000-0000-4000-8000-000000000001';
  const agent = '00000000-0000-4000-8000-000000000003';
  const record = (id: string, line: object) => ({
    append: `.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript.jsonl`,
    text: `${JSON.stringify({ source: 'MODEL', status: 'DONE', model: 'gemini-4-neon-high', ...line })}\n`,
  });
  const update = (fields: object, sessionId = main) => ({
    out: { jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: fields } },
  });
  const says = (text: string, step: number) => [
    record(main, { step_index: step, type: 'PLANNER_RESPONSE', content: text }),
    update({
      ...{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
      messageId: `step-${String(step)}`,
    }),
  ];
  const result = (id: number, value: object) => ({ out: { jsonrpc: '2.0', id, result: value } });
  const prompted = (id: number, text: string, sessionId = main) => ({
    in: { id, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text }] } },
  });
  const begin = [
    { in: { id: 1, method: 'initialize' } },
    result(1, { protocolVersion: 1, agentCapabilities: {} }),
    { in: { id: 2, method: 'session/new' } },
    { append: '.gemini/antigravity-cli/mcp/yoke/echo_marker.json', text: '{}' },
    result(2, { sessionId: main }),
    prompted(3, 'the message'),
  ];
  const args = { Prompt: 'Look around', Role: 'Reader', TypeName: 'self' };
  const quoted = Object.fromEntries(Object.entries(args).map(([key, value]) => [key, JSON.stringify(value)]));
  const call = { toolCallId: 't1', name: 'invoke_subagent', rawInput: args };
  const startsAgent = [
    record(main, {
      ...{ step_index: 1, type: 'PLANNER_RESPONSE' },
      tool_calls: [{ name: 'invoke_subagent', args: quoted }],
    }),
    update({ sessionUpdate: 'tool_call', ...call, status: 'in_progress' }),
    record(main, {
      ...{ step_index: 2, type: 'GENERIC' },
      content: `Created the following subagent:\n{\n  "conversationId":  "${agent}"\n}`,
    }),
    update({ sessionUpdate: 'tool_call_update', ...call, status: 'completed', rawOutput: 'ok' }),
  ];
  const opens = (id: number) => [
    { in: { id, method: 'session/resume', params: { sessionId: agent, mcpServers: [] } } },
    result(id, { sessionId: agent }),
  ];
  const agentSays = (text: string, step: number) =>
    record(agent, { step_index: step, type: 'PLANNER_RESPONSE', content: text });
  const told = (id: string, text: string) => ({ id: `00000000-0000-4000-8000-0000000000${id}`, text });

  it('takes a message while a subagent runs, in place of the prompt that is open', async () => {
    const events = await run(createAntigravityHarness, {
      transcript: [
        ...begin,
        ...startsAgent,
        ...says('Waiting for it.', 3),
        prompted(4, message.text),
        result(3, { stopReason: 'end_turn' }),
        { quiet: 50 },
        ...says('The tests too.', 5),
        result(4, { stopReason: 'end_turn' }),
      ],
      onEvent: on(waits, send),
    });
    const lines = story(events);
    expect(lines).toContain(`took ${message.id}`);
    expect(lines.indexOf('The tests too.')).toBeGreaterThan(lines.indexOf(`took ${message.id}`));
    expect(lines.at(-1)).toBe('turn.completed');
  });

  it('goes on with another model next to a subagent, or with its own where the login has no such', async () => {
    const models = {
      currentModelId: 'small-low',
      availableModels: ['small-low', 'large-high'].map((modelId) => ({ modelId, name: modelId })),
    };
    for (const model of ['large', 'unknown']) {
      const events = await run(createAntigravityHarness, {
        transcript: [
          ...begin.slice(0, -2),
          result(2, { sessionId: main, models }),
          ...begin.slice(-1),
          ...startsAgent,
          ...says('Waiting for it.', 3),
          ...(model === 'large'
            ? [
                { in: { id: 4, method: 'session/set_model', params: { modelId: 'large-high' } } },
                result(4, {}),
                prompted(5, message.text),
              ]
            : [prompted(4, message.text)]),
          result(3, { stopReason: 'end_turn' }),
          ...says('The tests too.', 5),
          result(model === 'large' ? 5 : 4, { stopReason: 'end_turn' }),
        ],
        onEvent: on(waitsOnce(), (control) => {
          control.sendMessage({ ...other, choice: { ...other.choice, model } });
        }),
      });
      const lines = story(events);
      expect(lines).toContain('The tests too.');
      expect(lines.some((line) => line.startsWith('The model stays as it was.'))).toBe(model === 'unknown');
    }
  });

  it('stops one subagent, and does not wait for what the main agent says about it', async () => {
    const events = await run(createAntigravityHarness, {
      transcript: [
        ...begin,
        ...startsAgent,
        ...says('Waiting for it.', 3),
        ...opens(4),
        { in: { method: 'session/cancel', params: { sessionId: agent } } },
      ],
      onEvent: (event, control) => {
        if (waits(event)) control.stopActivity(agent);
      },
    });
    expect(story(events)).toEqual([
      '+ Reader',
      'Waiting for it.',
      'waiting',
      '- cancelled/stopped',
      'turn.completed',
    ]);
  });

  it('ends everything with a stop of the turn, and calls nothing of it finished', async () => {
    const events = await run(createAntigravityHarness, {
      transcript: [
        ...begin,
        ...startsAgent,
        agentSays('Looking.', 1),
        { in: { method: 'session/cancel', params: { sessionId: main } } },
        // It confirms, and only then is over.
        result(3, { stopReason: 'cancelled' }),
      ],
      onEvent: on(
        (event) => event.type === 'activity.message',
        (control) => {
          control.interrupt();
        },
      ),
    });
    expect(story(events)).toEqual(['+ Reader', '- cancelled/stopped', 'turn.failed']);
  });

  it('lets a person talk to a subagent, and shows once what it says', async () => {
    const events = await run(createAntigravityHarness, {
      transcript: [
        ...begin,
        ...startsAgent,
        ...says('Waiting for it.', 3),
        ...opens(4),
        prompted(5, 'Only the docs.', agent),
        agentSays('Only the docs, then.', 1),
        // The same again, now that its session is open.
        update(
          {
            ...{ sessionUpdate: 'agent_message_chunk', messageId: 'step-1' },
            content: { type: 'text', text: 'Only the docs, then.' },
          },
          agent,
        ),
        // Its session stays open for the next message.
        prompted(6, 'And be quick.', agent),
        result(5, { stopReason: 'end_turn' }),
        result(6, { stopReason: 'end_turn' }),
        ...says('It read the docs.', 5),
        result(3, { stopReason: 'end_turn' }),
      ],
      onEvent: (event, control) => {
        if (event.type === 'activity.started') expect(event.activity.takesMessages).toBe(true);
        if (waits(event)) control.messageActivity(agent, told('0b', 'Only the docs.'));
        if (event.type === 'activity.message') control.messageActivity(agent, told('0c', 'And be quick.'));
      },
    });
    expect(events.filter((event) => event.type === 'activity.message')).toHaveLength(1);
    expect(story(events).slice(-2)).toEqual(['It read the docs.', 'turn.completed']);
  });

  it('asks, ends its turn, and takes the next message as the answer', async () => {
    const question = { question: 'Which colour?', options: ['Red', 'Blue'], is_multi_select: false };
    const ask = { toolCallId: 't2', name: 'ask_question', rawInput: { questions: [question] } };
    const events = await run(createAntigravityHarness, {
      transcript: [
        ...begin,
        update({ sessionUpdate: 'tool_call', ...ask, status: 'in_progress' }),
        update({ sessionUpdate: 'tool_call_update', ...ask, status: 'pending' }),
        update({
          ...{ sessionUpdate: 'agent_message_chunk' },
          content: { type: 'text', text: '\nWhich colour?\n- [1] Red\n- [2] Blue' },
        }),
        result(3, { stopReason: 'end_turn' }),
      ],
    });
    expect(story(events)[0]).toBe('asks Which colour?');
    expect(events.find((event) => event.type === 'question.asked')).toMatchObject({
      questions: [{ multiple: false, options: [{ label: 'Red' }, { label: 'Blue' }] }],
    });
    expect(events.at(-1)?.type).toBe('turn.completed');
  });
});
