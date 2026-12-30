import type { HarnessEvent } from '@yoke/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { parseUsage } from './antigravity/limits.ts';
import { createAntigravityHarness, createClaudeCodeHarness, createCodexHarness } from './index.ts';
import { FixtureRunner, type FixtureOptions } from './testing/run-fixture.ts';
import { LimitsUnavailableError } from './vendor-limits.ts';

// The messages have the shape that the real CLIs gave against a local stand-in for their vendor.
const runner = new FixtureRunner();
afterEach(() => runner.cleanUp());

/** Of a CLI that says nothing about its cache. */
const BOTH = ['cacheReadTokens', 'cacheWriteTokens'];
const NONE = {
  inputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  reportedCostMicros: null,
};
const RESET = 1_798_551_240;
const RESETS_AT = '2026-12-29T13:34:00.000Z';
const WEEK_RESET = RESET + 3 * 86_400;
const WEEK_RESETS_AT = '2027-01-01T13:34:00.000Z';

const last = (events: HarnessEvent[]) => events.at(-1);
const limits = (events: HarnessEvent[]) =>
  events.flatMap((event) => (event.type === 'limits.reported' ? [event.limits] : []));
const soFar = (events: HarnessEvent[]) =>
  events.flatMap((event) => (event.type === 'usage.reported' ? [event.modelUsage] : []));
const usage = (events: HarnessEvent[]) => {
  const end = last(events);
  return end?.type === 'turn.completed' || end?.type === 'turn.failed' ? end.modelUsage : undefined;
};

describe('claude-code', () => {
  const run = async (
    messages: object[],
    { exit, ...options }: Partial<FixtureOptions> & { exit?: number } = {},
  ) => {
    const { events } = await runner.run(createClaudeCodeHarness, {
      secretEnv: { CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-claude-token-value' },
      transcript: [
        { in: { type: 'user' } },
        { out: { type: 'system', subtype: 'init', session_id: 's', model: 'claude-sonnet-5-6' } },
        ...messages.map((out) => ({ out })),
        ...(exit === undefined ? [] : [{ exit }]),
      ],
      ...options,
    });
    return events;
  };
  const result = { type: 'result', subtype: 'success', result: 'pong' };
  const sonnet = {
    inputTokens: 100,
    outputTokens: 50,
    cacheReadInputTokens: 3_000,
    cacheCreationInputTokens: 2_000,
    thinkingTokens: 20,
    costUSD: 0.006,
    costBasis: 'list',
  };

  it('takes the share of the turn, not the sum of a resumed session', async () => {
    const events = await run(
      [
        {
          ...result,
          total_cost_usd: 0.012,
          usage: { input_tokens: 100, output_tokens: 50 },
          modelUsage: { 'claude-sonnet-5-6': { ...sonnet, inputTokens: 200, costUSD: 0.012 } },
          model_usage_since_last_result: { 'claude-sonnet-5-6': sonnet },
        },
      ],
      { harnessSessionId: 's' },
    );
    expect(usage(events)).toEqual([
      {
        model: 'claude-sonnet-5-6',
        inputTokens: 100,
        cacheReadTokens: 3_000,
        cacheWriteTokens: 2_000,
        outputTokens: 50,
        reasoningTokens: 20,
        reportedCostMicros: 6_000,
      },
    ]);
  });

  it('reports each model of a turn, and no cost that is a guess', async () => {
    const guess = { inputTokens: 5, outputTokens: 1, costUSD: 0.5, costBasis: 'unknown' };
    const events = await run([
      { ...result, model_usage_since_last_result: { 'claude-sonnet-5-6': sonnet, 'claude-next': guess } },
    ]);
    expect(usage(events)).toMatchObject([
      { model: 'claude-sonnet-5-6', reportedCostMicros: 6_000 },
      {
        model: 'claude-next',
        inputTokens: 5,
        cacheReadTokens: 0,
        reportedCostMicros: null,
        unreported: BOTH,
      },
    ]);
    expect(usage(events)?.[0]).not.toHaveProperty('unreported');
  });

  it('counts tokens without a cost when the CLI does not report by model', async () => {
    const tokens = { input_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 };
    const events = await run([
      { ...result, total_cost_usd: 9, usage: { ...tokens, output_tokens: 5, service_tier: 'standard' } },
    ]);
    expect(usage(events)).toEqual([
      {
        ...{ ...NONE, model: null, inputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 },
        outputTokens: 5,
      },
    ]);
  });

  // The shape that the Messages API documents. The recordings have no counts in these places.
  const starts = (id: string, input: number, model = 'claude-sonnet-5-6', agent: string | null = null) => ({
    ...{ type: 'stream_event', parent_tool_use_id: agent },
    event: {
      type: 'message_start',
      message: { id, model, usage: { input_tokens: input, output_tokens: 1 } },
    },
  });
  const grows = (output: number, agent: string | null = null) => ({
    ...{ type: 'stream_event', parent_tool_use_id: agent },
    event: { type: 'message_delta', delta: {}, usage: { output_tokens: output } },
  });
  const whole = (id: string, input: number, output: number) => ({
    type: 'assistant',
    message: {
      ...{ id, model: 'claude-sonnet-5-6', content: [] },
      usage: { input_tokens: input, output_tokens: output },
    },
  });
  const tokens = (inputTokens: number, outputTokens: number, model = 'claude-sonnet-5-6') => ({
    ...{ ...NONE, model, inputTokens, outputTokens, unreported: BOTH },
  });

  it('counts messages while they come, each once, and those of subagents by their model', async () => {
    const said = [
      starts('a', 100),
      // Comes for each part of a message, with the counts of its start.
      whole('a', 100, 1),
      starts('b', 7, 'claude-haiku-5-5', 'tool-1'),
      grows(20),
      grows(9, 'tool-1'),
      starts('c', 300),
      whole('c', 300, 1),
      { type: 'stream_event', event: { type: 'message_stop' } },
    ];
    const events = await run(said, { exit: 1 });
    expect(soFar(events)).toEqual([
      [tokens(100, 1)],
      [tokens(100, 1), tokens(7, 1, 'claude-haiku-5-5')],
      [tokens(100, 20), tokens(7, 1, 'claude-haiku-5-5')],
      [tokens(100, 20), tokens(7, 9, 'claude-haiku-5-5')],
      [tokens(400, 21), tokens(7, 9, 'claude-haiku-5-5')],
    ]);
    // It stopped without a result, so there is no final report.
    expect(last(events)?.type).toBe('turn.failed');
    expect(usage(events)).toBeUndefined();
  });

  it('says which counts of the cache were missing in one of the messages', async () => {
    const cached = {
      ...{ type: 'stream_event', parent_tool_use_id: null },
      event: {
        type: 'message_start',
        message: {
          ...{ id: 'a', model: 'claude-sonnet-5-6' },
          usage: { input_tokens: 1, cache_read_input_tokens: 9, cache_creation_input_tokens: 0 },
        },
      },
    };
    const events = await run([cached, grows(20), starts('b', 5)], { exit: 1 });
    expect(soFar(events)[1]).toMatchObject([{ cacheReadTokens: 9, outputTokens: 20 }]);
    expect(soFar(events)[1]?.[0]).not.toHaveProperty('unreported');
    expect(soFar(events).at(-1)).toMatchObject([{ inputTokens: 6, cacheReadTokens: 9, unreported: BOTH }]);
  });

  it('leaves the last word to the result, unless that has only zeros', async () => {
    const final = { model_usage_since_last_result: { 'claude-sonnet-5-6': sonnet } };
    expect(usage(await run([starts('a', 100), { ...result, ...final }]))).toMatchObject([
      { inputTokens: 100, outputTokens: 50, reportedCostMicros: 6_000 },
    ]);
    const cut = { type: 'result', subtype: 'error_during_execution', is_error: true };
    const none = await run([starts('a', 100), { ...cut, usage: { input_tokens: 0, output_tokens: 0 } }]);
    expect(usage(none)).toBeUndefined();
    expect(soFar(none)).toEqual([[tokens(100, 1)]]);
  });

  it('reports the windows of a subscription, once while they stay the same', async () => {
    const info = {
      ...{ status: 'allowed_warning', rateLimitType: 'seven_day_opus', utilization: 0.93 },
      ...{ resetsAt: WEEK_RESET, isUsingOverage: false },
      unifiedWindows: { five_hour: { utilization: 0.4249, resetsAt: RESET, status: 'allowed' } },
    };
    const event = { type: 'rate_limit_event', rate_limit_info: info };
    // Without the headers of a subscription there is only this.
    const empty = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } };
    expect(limits(await run([empty, event, event, result]))).toEqual([
      {
        plan: null,
        windows: [
          { id: 'five_hour', scope: null, minutes: 300, usedPercent: 42.5, resetsAt: RESETS_AT },
          { id: 'seven_day_opus', scope: 'Opus', minutes: 10_080, usedPercent: 93, resetsAt: WEEK_RESETS_AT },
        ],
      },
    ]);
  });

  it('says which limit ended a turn', async () => {
    const info = { status: 'rejected', rateLimitType: 'five_hour', resetsAt: RESET };
    const events = await run([
      { type: 'rate_limit_event', rate_limit_info: info },
      {
        ...{ ...result, is_error: true, result: "You've hit your 5-hour limit" },
        ...{ api_error_status: 429, api_error: 'usage_limit_reached' },
      },
    ]);
    expect(limits(events)).toMatchObject([{ windows: [{ id: 'five_hour', usedPercent: 100 }] }]);
    expect(last(events)).toMatchObject({
      type: 'turn.failed',
      error: "You've hit your 5-hour limit",
      limit: { window: 'five_hour', minutes: 300, resetsAt: RESETS_AT },
    });
  });

  it('knows a refusal of an API key by its status, and no other error', async () => {
    const failed = { ...result, is_error: true };
    const refused = await run([{ ...failed, result: 'Request rejected (429)', api_error_status: 429 }]);
    expect(last(refused)).toMatchObject({ limit: { window: null, minutes: null, resetsAt: null } });
    const other = await run([{ ...failed, result: 'overloaded', api_error_status: 529 }]);
    expect(last(other)).not.toHaveProperty('limit');
  });
});

describe('codex', () => {
  const tokens = (input: number, output: number) => ({
    inputTokens: input,
    cachedInputTokens: input / 2,
    cacheWriteInputTokens: input / 10,
    outputTokens: output,
    reasoningOutputTokens: 1,
  });
  const updated = (turnId: string, total: object, latest: object, threadId = 's') => ({
    method: 'thread/tokenUsage/updated',
    params: { threadId, turnId, tokenUsage: { total, last: latest } },
  });
  const started = {
    method: 'turn/started',
    params: { threadId: 's', turn: { id: 't', status: 'inProgress' } },
  };
  const completed = {
    method: 'turn/completed',
    params: { threadId: 's', turn: { id: 't', status: 'completed' } },
  };
  const key = { OPENAI_API_KEY: 'synthetic-key-value' };
  const plan = { YOKE_CODEX_AUTH_JSON: JSON.stringify({ auth_mode: 'chatgpt' }) };

  const run = async (
    messages: object[],
    options: Partial<FixtureOptions> = {},
    beforeTurn: object[] = [],
  ) => {
    const { events, cli } = await runner.run(createCodexHarness, {
      secretEnv: key,
      model: 'gpt-6.2-sol',
      transcript: [
        { in: { id: 1 } },
        { out: { id: 1, result: {} } },
        { in: { method: 'initialized' } },
        { in: { id: 2 } },
        { out: { id: 2, result: { thread: { id: 's' }, model: 'gpt-6.2-sol' } } },
        ...beforeTurn.map((out) => ({ out })),
        { in: { id: 3 } },
        { out: { id: 3, result: { turn: { id: 't' } } } },
        ...messages.map((out) => ({ out })),
      ],
      ...options,
    });
    expect(cli.mismatch).toBeNull();
    return { events, asked: cli.received.map(({ method }) => method) };
  };

  it('counts the requests of a turn, with the cache apart from the input', async () => {
    const { events } = await run([
      started,
      updated('t', tokens(100, 10), tokens(100, 10)),
      updated('t', tokens(300, 30), tokens(200, 20)),
      completed,
    ]);
    expect(usage(events)).toEqual([
      {
        ...{ model: 'gpt-6.2-sol', inputTokens: 120, cacheReadTokens: 150, cacheWriteTokens: 30 },
        ...{ outputTokens: 30, reasoningTokens: 1, reportedCostMicros: null },
      },
    ]);
    expect(soFar(events)).toMatchObject([[{ outputTokens: 10 }], [{ outputTokens: 30 }]]);
  });

  it('says that a version without cache writes did not report them', async () => {
    const { cacheWriteInputTokens: _, ...without } = tokens(100, 10);
    const { events } = await run([started, updated('t', without, without), completed]);
    expect(usage(events)).toMatchObject([
      { inputTokens: 50, cacheReadTokens: 50, cacheWriteTokens: 0, unreported: ['cacheWriteTokens'] },
    ]);
  });

  it('starts where a resumed thread left off', async () => {
    const { events } = await runner.run(createCodexHarness, {
      secretEnv: key,
      transcript: 'codex-resume',
      harnessSessionId: '00000000-0000-4000-8000-000000000001',
    });
    // The recorded thread had 22,006 tokens in, 10,990 of them from the turn before.
    expect(usage(events)).toMatchObject([{ inputTokens: 29, cacheReadTokens: 10_987, outputTokens: 7 }]);
  });

  it('adds subagents, whose model is not known', async () => {
    const { events } = await run([
      started,
      updated('t', tokens(100, 10), tokens(100, 10)),
      updated('other', tokens(40, 4), tokens(40, 4), 'subagent'),
      completed,
    ]);
    expect(usage(events)).toMatchObject([
      { model: 'gpt-6.2-sol', outputTokens: 10 },
      { model: null, outputTokens: 4 },
    ]);
  });

  const window = (usedPercent: number, windowDurationMins: number, resetsAt: number) => ({
    ...{ usedPercent, windowDurationMins, resetsAt },
  });
  const snapshot = (used: number) => ({
    ...{ limitId: 'codex', limitName: null, planType: null },
    ...{ primary: window(used, 300, RESET), secondary: window(7, 10_080, WEEK_RESET) },
  });
  const rateLimits = (used: number) => ({
    method: 'account/rateLimits/updated',
    params: { rateLimits: snapshot(used) },
  });
  const other = {
    ...{ limitId: 'codex_astra', limitName: 'GPT-6 Astra', planType: 'plus', secondary: null },
    primary: window(3, 10_080, WEEK_RESET),
  };
  const read = {
    'account/rateLimits/read': {
      result: { rateLimits: snapshot(42), rateLimitsByLimitId: { codex: snapshot(42), codex_astra: other } },
    },
  };

  it('puts the limits of a plan together from one question and the updates', async () => {
    const { events, asked } = await run([started, { method: 'item/started', params: {} }], {
      ...{ secretEnv: plan, asides: read, harness: { interruptGraceMs: 50 } },
      onEvent: (event, control) => {
        if (event.type === 'limits.reported') control.interrupt();
      },
    });
    expect(asked.filter((method) => method === 'account/rateLimits/read')).toHaveLength(1);
    expect(limits(events)).toEqual([
      {
        plan: 'plus',
        windows: [
          { id: 'codex/300', scope: null, minutes: 300, usedPercent: 42, resetsAt: RESETS_AT },
          { id: 'codex/10080', scope: null, minutes: 10_080, usedPercent: 7, resetsAt: WEEK_RESETS_AT },
          {
            ...{ id: 'codex_astra/10080', scope: 'GPT-6 Astra', minutes: 10_080, usedPercent: 3 },
            resetsAt: WEEK_RESETS_AT,
          },
        ],
      },
    ]);
  });

  it('asks nothing with an API key, and goes on without an answer', async () => {
    const withKey = await run([started, rateLimits(43), completed]);
    expect(withKey.asked).not.toContain('account/rateLimits/read');
    expect(limits(withKey.events)).toEqual([]);
    const refused = await run([started, rateLimits(43), completed], { secretEnv: plan });
    expect(limits(refused.events)).toMatchObject([{ plan: null, windows: [{ usedPercent: 43 }, {}] }]);
    expect(last(refused.events)).toMatchObject({ type: 'turn.completed' });
  });

  it('says which limit ended a turn', async () => {
    const failed = (codexErrorInfo: unknown) => ({
      method: 'turn/completed',
      params: {
        threadId: 's',
        turn: {
          id: 't',
          status: 'failed',
          error: { message: 'You’ve hit your usage limit.', codexErrorInfo },
        },
      },
    });
    const hit = await run([started, rateLimits(100), failed('usageLimitExceeded')], { secretEnv: plan });
    expect(last(hit.events)).toMatchObject({
      type: 'turn.failed',
      limit: { window: 'codex/300', minutes: 300, resetsAt: RESETS_AT },
    });
    const spent = await run([started, failed('apiKeySpendLimitExceeded')]);
    expect(last(spent.events)).toMatchObject({ limit: { window: null, resetsAt: null } });
    const lost = await run([started, failed({ httpConnectionFailed: { httpStatusCode: 502 } })]);
    expect(last(lost.events)).not.toHaveProperty('limit');
  });
});

describe('antigravity', () => {
  const USAGE = {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              {
                ...{ id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly' },
                ...{ remaining_fraction: 0.6352144, reset_time: '2027-01-04T12:53:04Z' },
              },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
            ],
          },
        ],
      },
    },
  };
  const WINDOWS = [
    {
      id: 'gemini-weekly',
      scope: null,
      minutes: 10_080,
      usedPercent: 36.5,
      resetsAt: '2027-01-04T12:53:04.000Z',
    },
    { id: 'gemini-5h', scope: null, minutes: 300, usedPercent: 0, resetsAt: null },
  ];
  const run = (
    transcript: string | object[],
    asides = {},
    secretEnv: Record<string, string> = { GEMINI_API_KEY: 'k' },
  ) => runner.run(createAntigravityHarness, { transcript, asides, secretEnv });

  it('counts each answer once, for the model that the record names', async () => {
    const { events } = await run('antigravity-mcp-policy');
    expect(usage(events)).toEqual([
      {
        ...{ ...NONE, model: 'gemini-4-neon-high', inputTokens: 12, cacheReadTokens: 8 },
        ...{ outputTokens: 10, reasoningTokens: 6, unreported: ['cacheWriteTokens'] },
      },
    ]);
  });

  /** One that lasts long enough for the answer about the limits. */
  const TURN = [
    ...[{ in: { id: 1 } }, { out: { id: 1, result: {} } }],
    ...[{ in: { id: 2 } }, { out: { id: 2, result: { sessionId: 's' } } }],
    { append: '.gemini/antigravity-cli/mcp/yoke/echo_marker.json', text: '{}' },
    ...[{ in: { id: 3 } }, { wait: 1_000 }, { out: { id: 3, result: { stopReason: 'end_turn' } } }],
  ];

  it('reports the limits of a plan, and asks nothing with a key', async () => {
    const subscribed = { YOKE_AGY_TOKEN: JSON.stringify({ token: {} }) };
    const { events } = await run(TURN, { usage: USAGE }, subscribed);
    expect(events.find(({ type }) => type === 'limits.reported')).toMatchObject({
      limits: { windows: WINDOWS },
    });
    const keyed = await run(TURN, { usage: USAGE });
    expect(keyed.events.map(({ type }) => type)).not.toContain('limits.reported');
    // An answer that is not understood is no reason to fail.
    const odd = await run(TURN, { usage: { status: 'ERROR' } }, subscribed);
    expect(odd.events.at(-1)).toMatchObject({ type: 'turn.completed' });
  });

  it('names a group only beside others', () => {
    expect(parseUsage(JSON.stringify(USAGE), 'free')).toEqual({ plan: 'free', windows: WINDOWS });
    const { groups } = USAGE.command.data;
    const two = { ...USAGE, command: { data: { groups: [...groups, { ...groups[0], name: 'Claude' }] } } };
    expect(parseUsage(JSON.stringify(two)).windows.map(({ scope }) => scope)).toEqual([
      ...['Gemini Models', 'Gemini Models', 'Claude', 'Claude'],
    ]);
    expect(() => parseUsage('Error: Please sign in')).toThrow(LimitsUnavailableError);
  });
});
