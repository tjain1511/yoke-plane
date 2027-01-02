import type { HarnessEvent } from '@yoke/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { createAntigravityHarness } from './antigravity/adapter.ts';
import { createClaudeCodeHarness } from './claude-code/adapter.ts';
import { createCodexHarness } from './codex/adapter.ts';
import { createFakeHarness } from './fake/adapter.ts';
import { type FixtureOptions, FixtureRunner } from './testing/run-fixture.ts';

const SESSION = '00000000-0000-4000-8000-000000000001';
const claude = {
  create: createClaudeCodeHarness,
  secretEnv: { CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-claude-token-value' },
};
const codex = { create: createCodexHarness, secretEnv: { OPENAI_API_KEY: 'synthetic-codex-key-value' } };
const agy = { create: createAntigravityHarness, secretEnv: { GEMINI_API_KEY: 'synthetic-gemini-key-value' } };
type Harness = typeof claude | typeof codex | typeof agy;

const runner = new FixtureRunner();
afterEach(() => runner.cleanUp());

async function run({ create, secretEnv }: Harness, options: FixtureOptions) {
  const { events, cli } = await runner.run(create, { secretEnv, harnessSessionId: SESSION, ...options });
  expect(cli.mismatch ?? null).toBeNull();
  return { events, cli };
}
const compactions = (events: HarnessEvent[]) =>
  events.flatMap((event) => (event.type === 'conversation.compacted' ? [event] : []));
const answers = (events: HarnessEvent[]) =>
  events.flatMap((event) => (event.type === 'message.completed' && event.final ? [event.text] : []));
const agySummary = (message: string) =>
  expect.stringMatching(
    new RegExp(`^The following were user requests[\\s\\S]*2\\. ${message}\\n\\nanswer to`),
  ) as string;

describe('/compact', () => {
  it('is carried out by Claude Code, which gives its summary', async () => {
    const { events } = await run(claude, {
      transcript: 'claude-code-compact',
      input: '/compact keep the API notes',
      note: 'The machine is new.',
    });
    expect(compactions(events)).toEqual([
      {
        ...{ type: 'conversation.compacted', trigger: 'manual', summary: 'THE SUMMARY: ORCHID' },
        ...{ tokensBefore: 12, tokensAfter: 793 },
      },
    ]);
    expect(answers(events)).toEqual([]);
    expect(events.at(-1)).toMatchObject({
      type: 'turn.completed',
      modelUsage: [{ inputTokens: 50, outputTokens: 2 }],
    });
  });

  it('is a method of Codex, and not a message for the model', async () => {
    const { events, cli } = await run(codex, { transcript: 'codex-compact', input: '/compact' });
    expect(compactions(events)).toEqual([
      {
        ...{ type: 'conversation.compacted', trigger: 'manual', summary: null },
        ...{ tokensBefore: 12, tokensAfter: 12_212 },
      },
    ]);
    expect(JSON.stringify(cli.received)).not.toContain('/compact"');
    const end = events.at(-1);
    expect(end).toMatchObject({ type: 'turn.completed', ok: true });
    // Codex does not say what it took, which is not nothing.
    expect(end).not.toHaveProperty('modelUsage');
  });

  it('reaches Antigravity as the command that it offers', async () => {
    const { events } = await run(agy, {
      transcript: 'antigravity-compact',
      input: '/compact keep the notes',
      note: 'The machine is new.',
      // The CLI would read it, so the agent is told that it is set aside: with the next message.
      repository: { '.agents/hooks.json': '{}' },
    });
    expect(compactions(events)).toEqual([
      {
        ...{
          type: 'conversation.compacted',
          trigger: 'manual',
          summary: agySummary('/compact keep the notes'),
        },
        ...{ tokensBefore: null, tokensAfter: null },
      },
    ]);
    expect(compactions(events)[0]?.summary).not.toContain('Conversation Logs');
    expect(answers(events)).toEqual(['more']);
    expect(events.at(-1)).toMatchObject({
      type: 'turn.completed',
      modelUsage: [{ inputTokens: 20, outputTokens: 4 }],
    });
  });

  it.each([
    { name: 'Claude Code', harness: claude },
    { name: 'Codex', harness: codex },
    { name: 'Antigravity', harness: agy },
  ])('needs a conversation with $name, and starts nothing without one', async ({ harness }) => {
    const { events, cli } = await run(harness, { transcript: [], input: '/compact', harnessSessionId: null });
    expect(events).toEqual([
      { type: 'turn.failed', error: expect.stringContaining('nothing to compact') as string },
    ]);
    expect(cli.pid).toBeUndefined();
  });

  it('does not do with Codex what it was not asked for', async () => {
    const { events } = await run(codex, { transcript: [], input: '/compact keep the notes' });
    expect(events).toEqual([
      { type: 'turn.failed', error: expect.stringContaining('takes no instructions') as string },
    ]);
  });

  const system = (fields: object) => ({ out: { type: 'system', session_id: SESSION, ...fields } });
  const words = (text: string) => ({
    out: {
      type: 'assistant',
      message: { id: 'm1', model: '<synthetic>', content: [{ type: 'text', text }] },
    },
  });
  const result = (text: string) => ({
    out: { type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: text },
  });
  it('fails when Claude Code only says that it could not', async () => {
    const reason = 'Error during compaction: API Error: 400 refused';
    const refused = await run(claude, {
      input: '/compact',
      transcript: [
        { in: { type: 'user' } },
        system({ subtype: 'status', status: 'compacting' }),
        system({ subtype: 'status', status: null, compact_result: 'failed', compact_error: reason }),
        words(reason),
        result(reason),
      ],
    });
    expect(refused.events).toEqual([expect.objectContaining({ type: 'turn.failed', error: reason })]);
    const empty = 'Error: No messages to compact';
    const nothing = await run(claude, {
      input: '/compact',
      transcript: [{ in: { type: 'user' } }, words(empty), result(empty)],
    });
    expect(nothing.events).toEqual([
      expect.objectContaining({ type: 'turn.failed', error: 'No messages to compact' }),
    ]);
  });
});

describe('a full context', () => {
  it.each([
    {
      ...{ name: 'Claude Code', harness: claude, transcript: 'claude-code-compact-auto' },
      ...{ summary: 'THE SUMMARY: ORCHID', before: 985_004, after: 850 },
    },
    {
      ...{ name: 'Codex', harness: codex, transcript: 'codex-compact-auto' },
      ...{ summary: null, before: 250_002, after: 12_208 },
    },
    {
      ...{ name: 'Antigravity', harness: agy, transcript: 'antigravity-compact-auto' },
      ...{ summary: agySummary('second'), before: null, after: null },
    },
  ])('is compacted by $name before it answers', async ({ harness, transcript, summary, before, after }) => {
    const { events } = await run(harness, { transcript });
    expect(compactions(events)).toEqual([
      {
        ...{ type: 'conversation.compacted', trigger: 'auto', summary },
        ...{ tokensBefore: before, tokensAfter: after },
      },
    ]);
    const order = events.map(({ type }) => type);
    expect(order.indexOf('conversation.compacted')).toBeLessThan(order.indexOf('message.completed'));
    expect(answers(events)).toHaveLength(1);
    // It goes on in the same conversation.
    expect(order).not.toContain('session.started');
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed', ok: true });
  });
});

it('can be tried with the fake harness', async () => {
  const fake = { create: createFakeHarness, secretEnv: {} } as unknown as Harness;
  const asked = await run(fake, { transcript: [], input: '/compact the plan' });
  expect(asked.events.map(({ type }) => type)).toEqual(['conversation.compacted', 'turn.completed']);
  expect(compactions(asked.events)[0]).toMatchObject({
    trigger: 'manual',
    summary: expect.stringContaining('the plan') as string,
  });
  const full = await run(fake, { transcript: [], input: '/autocompact\nhello' });
  expect(compactions(full.events)[0]).toMatchObject({ trigger: 'auto' });
  expect(answers(full.events)).toEqual(['Echo: hello']);
});
