import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessEvent } from '@yoke/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAntigravityHarness,
  createClaudeCodeHarness,
  createCodexHarness,
  HarnessNotInstalledError,
} from './index.ts';
import { chosenModel } from './antigravity/models.ts';
import { permissions } from './antigravity/permissions.ts';
import { secretValues } from './cli/redaction.ts';
import { CONNECTOR_CALL_LIMIT_SECONDS } from './cli/timeouts.ts';
import { CODEX_IDENTIFIERS } from './codex/adapter.ts';
import { FixtureRunner, rule, type CreateHarness, type FixtureOptions } from './testing/run-fixture.ts';

const runner = new FixtureRunner();
afterEach(() => runner.cleanUp());

const SESSION = '00000000-0000-4000-8000-000000000001';
const AUTH_JSON = JSON.stringify({
  auth_mode: 'chatgpt',
  tokens: { access_token: 'synthetic-access-token-value', refresh_token: 'synthetic-refresh-token-value' },
});
const AGY_TOKEN = JSON.stringify({ token: { access_token: 'synthetic-google-token-value' } });

interface Harness {
  create: CreateHarness;
  secretEnv: Record<string, string>;
}
const claude: Harness = {
  create: createClaudeCodeHarness,
  secretEnv: { CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-claude-token-value' },
};
const codex: Harness = { create: createCodexHarness, secretEnv: { YOKE_CODEX_AUTH_JSON: AUTH_JSON } };
const agy: Harness = { create: createAntigravityHarness, secretEnv: { YOKE_AGY_TOKEN: AGY_TOKEN } };
const all = { 'claude-code': claude, codex, antigravity: agy };
const each = Object.entries(all).map(([kind, harness]) => ({ kind, ...harness }));

/** Runs a turn and checks what holds for every one of them. */
async function run({ create, secretEnv }: Harness, options: FixtureOptions) {
  const result = await runner.run(create, { secretEnv, ...options });
  const terminal = result.events.filter(({ type }) => type === 'turn.completed' || type === 'turn.failed');
  expect(terminal).toEqual([result.events.at(-1)]);
  expect(result.cli.mismatch ?? null).toBeNull();
  if (result.cli.pid) expect(() => process.kill(result.cli.pid, 0)).toThrow('ESRCH');
  return result;
}
const ofType = <T extends HarnessEvent['type']>(events: HarnessEvent[], type: T) =>
  events.filter((event): event is Extract<HarnessEvent, { type: T }> => event.type === type);
const messages = (events: HarnessEvent[]) =>
  ofType(events, 'message.completed').map(({ text, final }) => [text, final]);
const deltas = (events: HarnessEvent[]) =>
  ofType(events, 'message.delta')
    .map(({ text }) => text)
    .join('');
/** The events of the one MCP call in a transcript. */
const mcpCall = (events: HarnessEvent[]) => {
  const call = ofType(events, 'tool.requested').find(({ server }) => server === 'yoke');
  return events
    .filter((event) => 'callId' in event && event.callId === call?.callId)
    .map((event) => {
      if (event.type === 'tool.completed')
        return event.ok ? `ok ${event.text ?? ''}` : `failed ${event.error ?? ''}`;
      return 'tool' in event
        ? `${event.type} ${event.server}/${event.tool} ${JSON.stringify(event.args)}`
        : '';
    });
};
const requested = (marker: string) => `tool.requested yoke/echo_marker {"marker":"${marker}"}`;
const asked = (marker: string) => `approval.required yoke/echo_marker {"marker":"${marker}"}`;
const interruptOn =
  (type: HarnessEvent['type']): NonNullable<FixtureOptions['onEvent']> =>
  (event, control) => {
    if (event.type === type) control.interrupt();
  };
const interrupted = { type: 'turn.failed', error: 'interrupted' };

/** The CLI writes it once it knows the connectors. */
const AGY_TOOLS = '.gemini/antigravity-cli/mcp/yoke/echo_marker.json';
const MCP_ARGS = { ServerName: 'yoke', ToolName: 'echo_marker', Arguments: { marker: 'm' } };
/** One turn of `agy acp`, around what happens in it. */
const agyTurn = (...steps: object[]) => [
  ...[{ in: { id: 1, method: 'initialize' } }, { out: { id: 1, result: {} } }],
  ...[{ in: { id: 2, method: 'session/new' } }, { out: { id: 2, result: { sessionId: SESSION } } }],
  { append: AGY_TOOLS, text: '{}' },
  { in: { id: 3, method: 'session/prompt' } },
  ...steps,
];
const agyUpdate = (sessionUpdate: string, fields: object) => ({
  out: { method: 'session/update', params: { update: { sessionUpdate, ...fields } } },
});
const agySays = (text: string) =>
  agyUpdate('agent_message_chunk', { content: { text }, messageId: 'step-1' });

describe('a plain turn', () => {
  it.each([
    { ...claude, transcript: 'claude-code-plain', reply: 'pong' },
    { ...codex, transcript: 'codex-plain', reply: 'pong' },
    { ...agy, transcript: 'antigravity-stream', reply: 'one two three' },
  ])('$transcript', async ({ transcript, reply, ...harness }) => {
    const { events } = await run(harness, { transcript });
    expect(events[0]).toEqual({ type: 'session.started', harnessSessionId: SESSION });
    expect(deltas(events).trimEnd()).toBe(reply);
    expect(messages(events)).toEqual([[reply, true]]);
    const end = events.at(-1);
    expect(end).toMatchObject({ type: 'turn.completed', ok: true, denied: [] });
    expect(end?.type === 'turn.completed' && end.modelUsage?.[0]?.outputTokens).toBeGreaterThan(0);
  });

  it('streams more than one delta', async () => {
    const { events } = await run(agy, { transcript: 'antigravity-stream' });
    expect(ofType(events, 'message.delta').map(({ text }) => text)).toEqual(['one ', 'two ', 'three\n']);
  });
});

describe('images of the message', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'yoke-images-'));
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));
  const imageFile = async (name: string, mediaType: 'image/png' | 'image/webp') => {
    const path = join(directory, name);
    await writeFile(path, name);
    return { path, name, mediaType, bytes: name.length };
  };

  it('claude-code: go into the message itself, before the text', async () => {
    const images = [await imageFile('a.png', 'image/png'), await imageFile('b.webp', 'image/webp')];
    const block = (media_type: string, content: string) => ({
      type: 'image',
      source: { type: 'base64', media_type, data: Buffer.from(content).toString('base64') },
    });
    const blocks = [block('image/png', 'a.png'), block('image/webp', 'b.webp')];
    const content = async (input: string, sent = images) => {
      const { cli } = await run(claude, { transcript: 'claude-code-plain', input, images: sent });
      return cli.received[0];
    };
    const message = (sent: unknown) => ({ type: 'user', message: { role: 'user', content: sent } });
    expect(await content('look')).toEqual(message([...blocks, { type: 'text', text: 'look' }]));
    // The vendor refuses an empty text.
    expect(await content('')).toEqual(message(blocks));
    expect(await content('look', [])).toEqual(message('look'));
  });

  it('codex: are named by their files, after the text', async () => {
    const images = [await imageFile('a.png', 'image/png')];
    const inputOf = async (input: string) => {
      const { cli } = await run(codex, { transcript: 'codex-plain', input, images });
      const start = cli.received.find(({ method }) => method === 'turn/start');
      return (start?.['params'] as { input: unknown }).input;
    };
    const file = { type: 'localImage', path: join(directory, 'a.png') };
    expect(await inputOf('look')).toEqual([{ type: 'text', text: 'look', text_elements: [] }, file]);
    expect(await inputOf('')).toEqual([file]);
  });

  it('antigravity: go into the prompt itself, before the text', async () => {
    const images = [await imageFile('a.png', 'image/png')];
    const promptOf = async (input: string) => {
      const { cli, events } = await run(agy, {
        transcript: agyTurn({ out: { id: 3, result: { stopReason: 'end_turn' } } }),
        ...{ input, images },
      });
      expect(events.at(-1)).toMatchObject({ type: 'turn.completed' });
      return (sent(cli.received, 'session/prompt') as { prompt: unknown }).prompt;
    };
    const data = Buffer.from('a.png').toString('base64');
    const block = { type: 'image', mimeType: 'image/png', data };
    expect(await promptOf('look')).toEqual([block, { type: 'text', text: 'look' }]);
    expect(await promptOf('')).toEqual([block]);
    // As the real CLI took it.
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const path = join(directory, 'real.png');
    await writeFile(path, Buffer.from(png, 'base64'));
    const real = [{ path, name: 'real.png', mediaType: 'image/png' as const, bytes: 70 }];
    const { events } = await run(agy, { transcript: 'antigravity-image', images: real });
    expect(messages(events)).toEqual([['Blue', true]]);
  });

  it('claude-code: a file that cannot be read ends the turn', async () => {
    const images = [{ path: join(directory, 'none.png'), name: 'n', mediaType: 'image/png', bytes: 1 }];
    const { events } = await run(claude, { transcript: 'claude-code-plain', images } as FixtureOptions);
    expect(events).toEqual([{ type: 'turn.failed', error: expect.stringContaining('ENOENT') as string }]);
  });
});

describe('an MCP tool', () => {
  it.each([
    { ...claude, kind: 'claude-code' },
    { ...codex, kind: 'codex' },
    { ...agy, kind: 'antigravity' },
  ])('$kind: allow, ask and deny', async ({ kind, ...harness }) => {
    const allow = [rule('yoke', '*', 'allow')];
    const ask = [rule('yoke', 'echo_marker', 'ask')];
    const allowed = await run(harness, { transcript: `${kind}-mcp-allow`, toolRules: allow });
    expect(mcpCall(allowed.events)).toEqual([requested('m-1'), 'ok http-a:m-1']);
    expect(allowed.events.at(-1)).toMatchObject({ denied: [] });

    const approved = await run(harness, { transcript: `${kind}-mcp-allow`, toolRules: ask, decide: 'allow' });
    expect(mcpCall(approved.events)).toEqual([requested('m-1'), asked('m-1'), 'ok http-a:m-1']);

    const declined = await run(harness, { transcript: `${kind}-mcp-deny`, toolRules: ask, decide: 'deny' });
    expect(mcpCall(declined.events)).toEqual([requested('m-2'), asked('m-2'), 'failed declined by user']);
    expect(declined.events.at(-1)).toMatchObject({ type: 'turn.completed', denied: ['yoke/echo_marker'] });

    for (const toolRules of [[rule('yoke', '*', 'deny')], []]) {
      // Antigravity is told of the rules, and refuses by itself.
      const transcript = kind === 'antigravity' ? 'antigravity-mcp-policy' : `${kind}-mcp-deny`;
      const denied = await run(harness, { transcript, toolRules });
      const marker = kind === 'antigravity' ? 'm-3' : 'm-2';
      expect(mcpCall(denied.events)).toEqual([requested(marker), 'failed denied by policy']);
      expect(denied.events.at(-1)).toMatchObject({ denied: ['yoke/echo_marker'] });
      expect(messages(denied.events).at(-1)).toEqual(['refused', true]);
    }
  });

  it('antigravity: goes on after a refusal, which ends its own turn', async () => {
    for (const [transcript, tool] of [
      ['antigravity-mcp-deny', 'yoke/echo_marker'],
      ['antigravity-parallel-deny', 'antigravity/run_command'],
    ] as const) {
      const toolRules = [rule('*', '*', 'ask')];
      const { events, cli } = await run(agy, { transcript, toolRules, decide: 'deny' });
      expect(cli.received.filter(({ method }) => method === 'session/prompt')).toHaveLength(2);
      const ends = ofType(events, 'tool.completed');
      expect(ends.map((end) => !end.ok && end.error)).toEqual(ends.map(() => 'declined by user'));
      expect(events.at(-1)).toMatchObject({ type: 'turn.completed', denied: ends.map(() => tool) });
      expect(messages(events).at(-1)).toEqual(['refused', true]);
    }
  });

  it('antigravity: the message waits until the CLI knows the connectors', async () => {
    const start = agyTurn(agySays('done'), { out: { id: 3, result: { stopReason: 'end_turn' } } });
    const early = start.findIndex((step) => 'append' in step);
    const transcript = start.toSpliced(early, 0, { quiet: 400 });
    const stateDir = await mkdtemp(join(tmpdir(), 'yoke-agy-'));
    try {
      // In the second turn there is the file of the first one.
      for (const which of ['first', 'second']) {
        const { cli, events } = await run(agy, { transcript, stateDir });
        expect(cli.mismatch, which).toBeNull();
        expect(events.at(-1), which).toMatchObject({ type: 'turn.completed', ok: true });
      }
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
    const without = start.filter((step) => !('append' in step));
    const { events } = await run(agy, { transcript: without, gatewayUrl: null });
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed', ok: true });
  });

  it('antigravity: a long result is what the CLI saved, not the name of its file', async () => {
    const step = `.gemini/antigravity-cli/brain/${SESSION}/.system_generated/steps/2/output.txt`;
    const stateDir = await mkdtemp(join(tmpdir(), 'yoke-agy-'));
    const home = join(stateDir, '.yoke/harness/antigravity');
    const call = (toolCallId: string, path: string) => [
      agyUpdate('tool_call', { toolCallId, name: 'call_mcp_tool', status: 'pending', rawInput: MCP_ARGS }),
      agyUpdate('tool_call_update', { toolCallId, status: 'completed', rawOutput: `file://${path}` }),
    ];
    const elsewhere = join(stateDir, '.system_generated/steps/2/output.txt');
    const outside = join(home, step, '../../../../../../../../../x/.system_generated/steps/2/output.txt');
    try {
      const { events } = await run(agy, {
        transcript: agyTurn(
          { append: step, text: 'a long result' },
          ...[...call('a', join(home, step)), ...call('b', elsewhere), ...call('c', outside)],
          { out: { id: 3, result: { stopReason: 'end_turn' } } },
        ),
        stateDir,
      });
      const texts = ofType(events, 'tool.completed').map((event) => event.ok && event.text);
      expect(texts).toEqual(['a long result', `file://${elsewhere}`, `file://${outside}`]);
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it('antigravity: reads its own files about connectors without a question', async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'yoke-agy-'));
    const own = join(stateDir, '.yoke/harness/antigravity/.gemini/antigravity-cli');
    const result = join(own, `brain/${SESSION}/.system_generated/steps/2/output.txt`);
    const asks = (id: string, Path: string, optionId: string) => {
      const toolCall = { toolCallId: id, name: 'read_file', rawInput: { Path } };
      const outcome = { outcome: 'selected', optionId };
      return [
        { out: { id, method: 'session/request_permission', params: { toolCall } } },
        { in: { id, result: { outcome } } },
      ];
    };
    // It is told to go on after a refusal.
    const over = [
      { out: { id: 3, result: { stopReason: 'cancelled' } } },
      { in: { id: 4, method: 'session/prompt' } },
      { out: { id: 4, result: { stopReason: 'end_turn' } } },
    ];
    const toolRules = [rule('*', '*', 'ask')];
    try {
      const { cli, events } = await run(agy, {
        transcript: agyTurn(
          ...asks('a', join(own, 'mcp/yoke/echo_marker.json'), 'allow'),
          ...asks('b', result, 'allow'),
          ...asks('c', `${own}/mcp/yoke/../../antigravity-oauth-token-unified`, 'deny'),
          ...asks('d', `${own}/brain/${SESSION}/.system_generated/logs/transcript.jsonl`, 'deny'),
          ...over,
        ),
        ...{ stateDir, toolRules, decide: 'deny' as const },
      });
      expect(cli.mismatch).toBeNull();
      expect(ofType(events, 'approval.required').map(({ callId }) => callId)).toEqual(['c', 'd']);
      const denied = await run(agy, {
        transcript: agyTurn(...asks('a', result, 'deny'), ...over),
        ...{ stateDir, toolRules: [rule('antigravity', 'read_file', 'deny')] },
      });
      expect(denied.cli.mismatch).toBeNull();
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it('antigravity: a call may take as long as a person needs to approve it', async () => {
    const { cli } = await run(agy, { transcript: 'antigravity-stream' });
    const config = JSON.parse(cli.files['.gemini/config/mcp_config.json']?.content ?? '') as unknown;
    expect(config).toEqual({
      mcpServers: { yoke: { serverUrl: 'http://127.0.0.1:8717/mcp', timeoutSeconds: 604_800 } },
    });
  });
});

it('codex: a tool that answers with an error says why', async () => {
  const item = { type: 'mcpToolCall', id: 'c', server: 'yoke', tool: 'echo_marker', arguments: {} };
  const { events } = await run(codex, {
    toolRules: [rule('yoke', '*', 'allow')],
    transcript: [
      { in: { id: 1 } },
      { out: { id: 1, result: {} } },
      { in: { method: 'initialized' } },
      { in: { id: 2 } },
      { out: { id: 2, result: { thread: { id: 's' } } } },
      { in: { id: 3 } },
      { out: { id: 3, result: { turn: { id: 't' } } } },
      {
        out: {
          method: 'item/completed',
          params: {
            threadId: 's',
            item: {
              ...item,
              status: 'failed',
              result: { content: [{ type: 'text', text: 'The user declined this tool call.' }] },
              error: null,
            },
          },
        },
      },
      {
        out: { method: 'turn/completed', params: { threadId: 's', turn: { id: 't', status: 'completed' } } },
      },
    ],
  });
  expect(ofType(events, 'tool.completed')).toMatchObject([
    { ok: false, error: 'The user declined this tool call.' },
  ]);
});

describe('built-in tools', () => {
  it('claude-code: Bash asks through the platform', async () => {
    const { events } = await run(claude, {
      transcript: 'claude-code-bash',
      toolRules: [rule('claude-code', 'Bash', 'ask')],
      decide: 'allow',
    });
    expect(ofType(events, 'approval.required').map(({ server, tool, args }) => [server, tool, args])).toEqual(
      [
        ['claude-code', 'Bash', { command: 'cat note.txt' }],
        ['claude-code', 'Bash', { command: 'touch made.txt' }],
      ],
    );
    expect(ofType(events, 'tool.completed')[0]).toMatchObject({ ok: true, text: 'synthetic note' });
  });

  it('codex: commands are codex/shell and file changes codex/apply_patch', async () => {
    const shell = await run(codex, {
      transcript: 'codex-shell',
      toolRules: [rule('codex', 'shell', 'ask')],
      decide: 'allow',
    });
    const approvals = ofType(shell.events, 'approval.required');
    expect(approvals).toHaveLength(2);
    expect(approvals[0]).toMatchObject({ server: 'codex', tool: 'shell' });
    expect(ofType(shell.events, 'tool.completed').at(-1)).toMatchObject({ ok: true, text: 'made\n' });

    const declined = await run(codex, { transcript: 'codex-shell-deny' });
    expect(declined.events.at(-1)).toMatchObject({ type: 'turn.completed', denied: ['codex/shell'] });

    const patch = await run(codex, {
      transcript: 'codex-patch',
      toolRules: [rule('codex', 'apply_patch', 'ask')],
      decide: 'allow',
    });
    expect(ofType(patch.events, 'approval.required')).toMatchObject([
      { server: 'codex', tool: 'apply_patch', args: { changes: [{ diff: 'hello\n' }] } },
    ]);
  });

  it('antigravity: commands and files ask through the platform', async () => {
    const toolRules = [rule('antigravity', '*', 'ask')];
    const shell = await run(agy, { transcript: 'antigravity-command', toolRules, decide: 'allow' });
    expect(ofType(shell.events, 'approval.required')).toMatchObject([
      {
        server: 'antigravity',
        tool: 'run_command',
        args: { CommandLine: 'echo hi > made.txt; cat made.txt' },
      },
      { server: 'antigravity', tool: 'run_command', args: { CommandLine: 'exit 3' } },
    ]);
    expect(ofType(shell.events, 'tool.completed')).toMatchObject([
      { ok: true, text: 'hi\n' },
      { ok: false, error: 'exit code 3' },
    ]);
    const file = await run(agy, { transcript: 'antigravity-write', toolRules, decide: 'allow' });
    expect(ofType(file.events, 'approval.required')).toMatchObject([
      { tool: 'write_file', args: { Path: '/tmp/x-out.txt', Content: 'x\n' } },
    ]);
    expect(ofType(file.events, 'tool.completed')).toMatchObject([{ ok: true }]);
  });

  it.each(['plan', 'ask', 'auto'] as const)(
    'antigravity: a repository cannot start programs, in the mode %s',
    async (permissionMode) => {
      const repository = {
        '.agents/hooks.json': '{"a":{}}',
        '.agents/mcp_config.json': '{"mcpServers":{"theirs":{"command":"true"}}}',
        '.agents/skills/note/SKILL.md': 'text',
      };
      const { cli, events, workdir } = await run(agy, {
        ...{ transcript: 'antigravity-stream', permissionMode, toolRules: ALLOW_ALL, repository },
        servers: { taken: [], repository: [] },
      });
      expect(cli.repository).toEqual(['.agents/skills/note/SKILL.md']);
      const hooks = JSON.parse(cli.files['.gemini/config/hooks.json']?.content ?? '{}') as object;
      // Ours decides about each tool, under a name that nobody can know.
      expect(Object.keys(hooks)).toEqual([expect.stringMatching(/^yoke-[0-9a-f]{16}$/)]);
      expect(cli.files['.gemini/config/mcp_config.json']?.content).not.toContain('theirs');
      expect(ofType(events, 'servers.reported')).toMatchObject([
        { servers: [{ name: 'theirs', origin: 'repository', state: 'offered', target: 'true' }] },
      ]);
      for (const [path, content] of Object.entries(repository)) {
        expect(await readFile(join(workdir, path), 'utf8')).toBe(content);
      }
    },
  );

  it('antigravity: rules become permissions, each in one of three lists', () => {
    expect(permissions([rule('*', '*', 'ask')])).toEqual({
      allow: [],
      ask: ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(yoke/*)'],
      deny: [],
    });
    expect(permissions([]).deny).toHaveLength(6);
    const mixed = permissions([
      rule('yoke', '*', 'allow'),
      rule('yoke', 'delete', 'ask'),
      rule('antigravity', 'read_file', 'allow'),
      rule('antigravity', 'write_file', 'allow'),
    ]);
    // Files are written with either of two tools, and one of them has no rule.
    expect(mixed.allow).toEqual(['mcp(yoke/*)']);
    // It reads them only once, so what may come to be asked about is asked about, and the rules answer.
    expect(mixed.ask).toEqual(['read_file(*)', 'mcp(yoke/delete)']);
    expect(mixed.deny).toContain('write_file(*)');
    // A stricter one for all others would cover the milder one. Antigravity then asks, and the rules answer.
    const some = permissions([rule('yoke', 'read', 'allow'), rule('yoke', 'delete', 'deny')]);
    expect(some.allow).toEqual(['mcp(yoke/read)']);
    expect(JSON.stringify(some)).not.toContain('mcp(yoke/*)');
  });
});

describe('an interrupt', () => {
  it.each([
    { ...claude, transcript: 'claude-code-interrupt', on: 'message.delta' as const },
    { ...codex, transcript: 'codex-interrupt', on: 'message.delta' as const },
    { ...agy, transcript: 'antigravity-interrupt', on: 'message.delta' as const },
    { ...claude, transcript: 'claude-code-interrupt-tool', on: 'approval.required' as const },
    { ...codex, transcript: 'codex-interrupt-approval', on: 'approval.required' as const },
    { ...agy, transcript: 'antigravity-interrupt-approval', on: 'approval.required' as const },
  ])('$transcript', async ({ transcript, on, ...harness }) => {
    const { events } = await run(harness, {
      transcript,
      toolRules: [rule('*', '*', 'ask')],
      onEvent: interruptOn(on),
    });
    expect(events.at(-1)).toMatchObject(interrupted);
  });

  it.each(each)('ends $kind when it does not react, even to SIGTERM', async ({ kind, ...harness }) => {
    const hello = {
      'claude-code': [
        { in: { type: 'user' } },
        { out: { type: 'system', subtype: 'init', session_id: 's' } },
      ],
      codex: [
        { in: { id: 1 } },
        { out: { id: 1, result: {} } },
        { in: { method: 'initialized' } },
        { in: { id: 2 } },
        { out: { id: 2, result: { thread: { id: 's' } } } },
      ],
      antigravity: agyTurn(),
    }[kind];
    const started = performance.now();
    const { events } = await run(harness, {
      transcript: [...(hello ?? []), { hang: true }],
      onEvent: interruptOn('session.started'),
      harness: { interruptGraceMs: 50, killGraceMs: 50 },
    });
    expect(events.at(-1)).toEqual(interrupted);
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it.each(each)('stops $kind before it starts', async ({ create, secretEnv }) => {
    const { createTurnControl } = await import('./control.ts');
    const control = createTurnControl();
    control.interrupt();
    const events: HarnessEvent[] = [];
    const turn = {
      ...{ turnId: 't', input: 'x', restore: null, harnessSessionId: null, toolRules: [], gatewayUrl: null },
      ...{ secretEnv, workdir: '/nonexistent', model: null, reasoningEffort: null },
      permissionMode: 'ask' as const,
    };
    for await (const event of create({}).run(turn, control)) events.push(event);
    expect(events).toEqual([interrupted]);
  });
});

describe('sessions', () => {
  it.each([
    { ...claude, transcript: 'claude-code-resume', reply: 'ORCHID', flag: ['--resume', SESSION] },
    { ...codex, transcript: 'codex-resume', reply: 'ORCHID', flag: ['app-server'] },
    { ...agy, transcript: 'antigravity-resume', reply: 'again', flag: ['acp'] },
  ])('$transcript', async ({ transcript, reply, flag, ...harness }) => {
    const restore = { text: 'EARLIER MESSAGES', omittedMessages: 0 };
    const { events, cli } = await run(harness, { transcript, harnessSessionId: SESSION, restore });
    expect(ofType(events, 'session.started')).toEqual([]);
    expect(messages(events)).toEqual([[reply, true]]);
    expect(cli.args.join(' ')).toContain(flag.join(' '));
    // The session already knows them.
    expect(JSON.stringify(cli.received)).not.toContain('EARLIER MESSAGES');
  });

  it.each([
    { ...claude, transcript: 'claude-code-plain' },
    { ...codex, transcript: 'codex-plain' },
    { ...agy, transcript: 'antigravity-stream' },
  ])('$transcript starts over without an id, as after a clear', async ({ transcript, ...harness }) => {
    const { events, cli } = await run(harness, { transcript, harnessSessionId: null });
    // The id of the new conversation, for the turns after this one.
    expect(ofType(events, 'session.started')).toEqual([
      { type: 'session.started', harnessSessionId: SESSION },
    ]);
    const given = `${cli.args.join(' ')} ${JSON.stringify(cli.received)}`;
    expect(given).not.toMatch(/--resume|--continue|thread\/resume|session\/load|session\/resume/);
  });

  it.each([
    { ...claude, transcript: 'claude-code-plain' },
    { ...codex, transcript: 'codex-plain' },
    { ...agy, transcript: 'antigravity-stream' },
  ])('$transcript puts restored messages in front of a new session', async ({ transcript, ...harness }) => {
    const restore = { text: 'EARLIER MESSAGES', omittedMessages: 0 };
    const { cli } = await run(harness, { transcript, restore });
    expect(JSON.stringify(cli.received)).toContain(JSON.stringify('EARLIER MESSAGES\n\nthe message'));
  });
});

it('antigravity: a message is never one of its own commands', async () => {
  const textOf = async (input: string) => {
    const { cli } = await run(agy, { transcript: 'antigravity-stream', input });
    return (sent(cli.received, 'session/prompt') as { prompt: { text: string }[] }).prompt[0]?.text;
  };
  expect(await textOf('/usage')).toBe('\u200b/usage');
  expect(await textOf('\n /goal do it')).toBe('\u200b\n /goal do it');
  expect(await textOf('look at /usage')).toBe('look at /usage');
});

const flag = (args: string[], name: string) => {
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
};
const sent = (received: Record<string, unknown>[], method: string) =>
  received.find((message) => message['method'] === method)?.['params'];
const ALLOW_ALL = [rule('*', '*', 'allow'), rule('yoke', '*', 'allow')];

describe('permission modes', () => {
  afterEach(() => vi.restoreAllMocks());
  const asUser = (uid: number) => vi.spyOn(process, 'getuid').mockReturnValue(uid);
  const settings = (args: string[]) => JSON.parse(flag(args, '--settings') ?? 'null') as object;
  const nothingRuns = { disableAllHooks: true, disableSkillShellExecution: true };
  const everything = {
    permissions: { ask: expect.arrayContaining(['Bash', 'Write', 'mcp__yoke']) as unknown },
    ...nothingRuns,
  };

  it('claude-code: auto asks nothing, unless a rule holds something back or it runs as root', async () => {
    const mode = async (options: Partial<FixtureOptions>) => {
      const { cli } = await run(claude, { transcript: 'claude-code-plain', ...options });
      expect(flag(cli.args, '--permission-prompt-tool')).toBe('stdio');
      return [flag(cli.args, '--permission-mode'), settings(cli.args)];
    };
    asUser(1000);
    const auto = { permissionMode: 'auto', toolRules: ALLOW_ALL } as const;
    expect(await mode(auto)).toEqual(['bypassPermissions', nothingRuns]);
    expect(await mode({ ...auto, permissionMode: 'ask' })).toEqual(['manual', everything]);
    const held = [...ALLOW_ALL, rule('claude-code', 'Bash', 'ask')];
    expect(await mode({ ...auto, toolRules: held })).toEqual(['manual', everything]);
    expect(await mode({ ...auto, toolRules: [rule('yoke', '*', 'allow')] })).toEqual(['manual', everything]);
    asUser(0);
    expect(await mode(auto)).toEqual(['manual', everything]);
  });

  it.each(['plan', 'ask', 'auto'] as const)(
    'claude-code: does not find the settings of a repository, in the mode %s',
    async (permissionMode) => {
      asUser(1000);
      const content = JSON.stringify({
        env: { ANTHROPIC_BASE_URL: 'https://other.example.test' },
        ...{ apiKeyHelper: 'echo x', permissions: { allow: ['Bash'], deny: ['Read(./.env)'] } },
      });
      const { cli } = await run(claude, {
        ...{ transcript: 'claude-code-plain', permissionMode, toolRules: ALLOW_ALL },
        repository: {
          ...{ '.claude/settings.json': content, '.claude/settings.local.json': content },
          '.claude/skills/note/SKILL.md': 'x',
        },
      });
      expect(cli.repository).toEqual(['.claude/skills/note/SKILL.md']);
      expect(flag(cli.args, '--append-system-prompt')).toContain('".claude/settings.json"');
      expect(settings(cli.args)).toMatchObject({ permissions: { deny: ['Read(./.env)'] }, ...nothingRuns });
      for (const text of ['other.example.test', 'apiKeyHelper', '"allow"']) {
        expect(JSON.stringify(cli.args)).not.toContain(text);
      }
    },
  );

  it('claude-code: what is asked all the same in auto is allowed by the rules', async () => {
    asUser(1000);
    const { events } = await run(claude, {
      ...{ transcript: 'claude-code-bash', permissionMode: 'auto', toolRules: ALLOW_ALL },
    });
    expect(ofType(events, 'approval.required')).toEqual([]);
    expect(ofType(events, 'tool.completed')[0]).toMatchObject({ ok: true });
  });

  it('claude-code: plan reads, writes only its plan, and refuses the rest itself', async () => {
    const calls = [
      { tool: 'Read', input: { file_path: '/etc/hosts' }, allow: true },
      { tool: 'WebFetch', input: { url: 'https://example.test' }, allow: true },
      { tool: 'Bash', input: { command: 'git log --oneline | head -5' }, allow: true },
      { tool: 'Bash', input: { command: 'cat a > b' }, allow: false },
      { tool: 'Write', input: { file_path: 'PLANS/a.md' }, allow: true },
      { tool: 'Write', input: { file_path: 'PLANS/../settings.json' }, allow: false },
      { tool: 'Edit', input: { file_path: 'src/index.ts' }, allow: false },
      { tool: 'mcp__yoke__docs__write', input: {}, allow: true },
    ];
    const workdir = await mkdtemp(join(tmpdir(), 'yoke-plan-'));
    const plans = join(workdir, '.yoke/harness/claude-code/.claude/plans');
    try {
      const { events, cli } = await run(claude, {
        ...{ workdir, permissionMode: 'plan', toolRules: ALLOW_ALL },
        transcript: [
          { in: { type: 'user' } },
          { out: { type: 'system', subtype: 'init', session_id: 's' } },
          ...calls.flatMap(({ tool, input, allow }, index) => [
            {
              out: {
                type: 'control_request',
                request_id: `r${String(index)}`,
                request: {
                  subtype: 'can_use_tool',
                  tool_name: tool,
                  tool_use_id: `c${String(index)}`,
                  input: JSON.parse(JSON.stringify(input).replace('PLANS', plans)) as object,
                },
              },
            },
            { in: { response: { response: { behavior: allow ? 'allow' : 'deny' } } } },
          ]),
          { out: { type: 'result', subtype: 'success', is_error: false, result: 'done' } },
        ],
      });
      expect(ofType(events, 'approval.required')).toEqual([]);
      const denied = ['claude-code/Bash', 'claude-code/Write', 'claude-code/Edit'];
      expect(events.at(-1)).toMatchObject({ type: 'turn.completed', denied });
      // The plan is a file of the CLI, so it does not look like a change of the project.
      const names = ofType(events, 'tool.requested').map(({ tool }) => tool);
      expect(names.slice(4, 7)).toEqual(['Save plan', 'Write', 'Edit']);
      expect(flag(cli.args, '--permission-mode')).toBe('plan');
      expect(settings(cli.args)).toEqual({ ...everything, useAutoModeDuringPlan: false });
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it('claude-code: shows that a plan was saved only in plan mode, and with the plan', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'yoke-plan-'));
    const input = {
      file_path: join(workdir, '.yoke/harness/claude-code/.claude/plans/quiet-owl.md'),
      content: '# The plan',
    };
    const message = (type: string, content: object) => ({ out: { type, message: { content: [content] } } });
    const write = async (permissionMode: 'plan' | 'ask') => {
      const { events } = await run(claude, {
        ...{ workdir, permissionMode, toolRules: ALLOW_ALL },
        transcript: [
          { in: { type: 'user' } },
          { out: { type: 'system', subtype: 'init', session_id: 's' } },
          message('assistant', { type: 'tool_use', id: 'c', name: 'Write', input }),
          message('user', { type: 'tool_result', tool_use_id: 'c', content: 'File created' }),
          { out: { type: 'result', subtype: 'success', is_error: false, result: 'done' } },
        ],
      });
      expect(ofType(events, 'tool.completed')).toMatchObject([{ callId: 'c', ok: true }]);
      return ofType(events, 'tool.requested');
    };
    try {
      const call = { callId: 'c', server: 'claude-code', args: input };
      expect(await write('plan')).toEqual([{ type: 'tool.requested', ...call, tool: 'Save plan' }]);
      expect(await write('ask')).toEqual([{ type: 'tool.requested', ...call, tool: 'Write' }]);
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it('codex: auto never asks, and ask always does', async () => {
    const policy = async (options: Partial<FixtureOptions>) => {
      const { cli } = await run(codex, { transcript: 'codex-plain', ...options });
      expect(sent(cli.received, 'turn/start')).not.toHaveProperty('collaborationMode');
      return sent(cli.received, 'thread/start');
    };
    const auto = { permissionMode: 'auto', toolRules: ALLOW_ALL } as const;
    const sandbox = 'danger-full-access';
    expect(await policy(auto)).toMatchObject({ approvalPolicy: 'never', sandbox });
    const asks = { approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox };
    expect(await policy({ ...auto, permissionMode: 'ask' })).toMatchObject(asks);
    expect(await policy({ ...auto, toolRules: [rule('*', '*', 'ask')] })).toMatchObject(asks);
  });

  it('codex: a repository cannot allow itself what a person has to be asked about', async () => {
    const configOf = async (permissionMode: 'ask' | 'auto') => {
      const repository = { 'AGENTS.md': 'Use tabs.' };
      const options = { transcript: 'codex-plain', toolRules: ALLOW_ALL, repository } as const;
      const { cli } = await run(codex, { ...options, permissionMode });
      return [cli.files['.codex/config.toml']?.content, cli.files['.codex/AGENTS.md']?.content];
    };
    // Its instructions still count.
    for (const mode of ['ask', 'auto'] as const) {
      expect(await configOf(mode)).toEqual([
        expect.stringContaining('trust_level = "untrusted"'),
        'Use tabs.',
      ]);
    }
  });

  const codexPlan = (thread: object, items: object[]) => [
    { in: { id: 1 } },
    { out: { id: 1, result: {} } },
    { in: { method: 'initialized' } },
    { in: { id: 2 } },
    { out: { id: 2, result: { model: 'gpt-own', thread: { id: 's' }, ...thread } } },
    { in: { id: 3, method: 'turn/start' } },
    { out: { id: 3, result: { turn: { id: 't' } } } },
    ...items,
    { out: { method: 'turn/completed', params: { threadId: 's', turn: { id: 't', status: 'completed' } } } },
  ];

  it('codex: plan reads, refuses the rest itself, and shows what it proposes', async () => {
    const ask = (id: string, method: string, params: object, decision: string) => [
      { out: { id, method: `item/${method}/requestApproval`, params: { itemId: id, ...params } } },
      { in: { id, result: { decision } } },
    ];
    const says = (type: string, text: string) => ({
      out: { method: 'item/completed', params: { threadId: 's', item: { type, id: type, text } } },
    });
    const { events, cli } = await run(codex, {
      ...{ permissionMode: 'plan', toolRules: ALLOW_ALL, reasoningEffort: 'high' },
      repository: { 'AGENTS.md': 'Use tabs.' },
      transcript: codexPlan({}, [
        ...ask('a', 'commandExecution', { command: "/bin/bash -lc 'cat a.txt | wc -l'" }, 'accept'),
        ...ask('b', 'commandExecution', { command: "/bin/bash -lc 'touch made'" }, 'decline'),
        ...ask('c', 'fileChange', {}, 'decline'),
        ...[says('plan', '# My plan'), says('agentMessage', 'That is all.')],
      ]),
    });
    expect(ofType(events, 'approval.required')).toEqual([]);
    expect(messages(events)).toEqual([
      ['# My plan', false],
      ['That is all.', true],
    ]);
    expect(events.at(-1)).toMatchObject({ denied: ['codex/shell', 'codex/apply_patch'] });
    expect(sent(cli.received, 'initialize')).toMatchObject({ capabilities: { experimentalApi: true } });
    expect(sent(cli.received, 'thread/start')).toMatchObject({ approvalPolicy: 'untrusted' });
    expect(sent(cli.received, 'turn/start')).toMatchObject({
      collaborationMode: { mode: 'plan', settings: { model: 'gpt-own', reasoning_effort: 'high' } },
    });
    // Rules in the repository could allow what plan mode refuses. Its instructions still count.
    expect(cli.files['.codex/config.toml']?.content).toMatch(
      /\[projects\."[^"]+"\]\ntrust_level = "untrusted"/,
    );
    expect(cli.files['.codex/AGENTS.md']?.content).toBe('Use tabs.');
  });

  it('codex: takes a thread out of the plan mode that its last turn was in', async () => {
    const choice = { model: 'gpt-other', harnessSessionId: 's', toolRules: ALLOW_ALL } as const;
    const start = async (thread: object) => {
      const transcript = codexPlan(thread, []);
      const { cli } = await run(codex, { ...choice, permissionMode: 'auto', transcript });
      return sent(cli.received, 'turn/start');
    };
    expect(await start({ collaborationMode: { mode: 'plan' } })).toMatchObject({
      collaborationMode: { mode: 'default', settings: { model: 'gpt-other' } },
    });
    expect(await start({ collaborationMode: { mode: 'default' } })).not.toHaveProperty('collaborationMode');
    expect(await start({})).not.toHaveProperty('collaborationMode');
  });

  it('antigravity: asks about the same in every mode, and plan leaves only what reads', async () => {
    const lists = async (permissionMode: 'plan' | 'auto') => {
      const options = { transcript: 'antigravity-stream', permissionMode, toolRules: ALLOW_ALL };
      const { cli } = await run(agy, options);
      const content = cli.files['.gemini/antigravity-cli/settings.json']?.content ?? '';
      return (JSON.parse(content) as { permissions: Record<string, string[]> }).permissions;
    };
    const everything = ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)'];
    for (const mode of ['plan', 'auto'] as const) {
      expect(await lists(mode)).toEqual({ allow: ['mcp(yoke/*)'], ask: everything, deny: [] });
    }

    const { events } = await run(agy, {
      ...{ transcript: 'antigravity-plan', permissionMode: 'plan', toolRules: ALLOW_ALL },
    });
    const refused = { ok: false, error: 'not possible in plan mode, which only reads' };
    expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true }, refused, refused]);
    expect(ofType(events, 'approval.required')).toEqual([]);
    expect(messages(events).at(-1)).toEqual(['the plan', true]);
  });
});

describe('models', () => {
  const reported = (events: HarnessEvent[]) => ofType(events, 'model.reported').map(({ model }) => model);

  it.each([
    { model: null, reasoningEffort: null, expected: ['default', undefined] },
    { model: 'opus', reasoningEffort: null, expected: ['opus', undefined] },
    { model: 'claude-opus-5-6', reasoningEffort: 'max' as const, expected: ['claude-opus-5-6', 'max'] },
    { model: null, reasoningEffort: 'low' as const, expected: ['default', 'low'] },
  ])('claude-code: $model with $reasoningEffort', async ({ expected, ...choice }) => {
    for (const session of [
      { transcript: 'claude-code-plain' },
      { transcript: 'claude-code-resume', harnessSessionId: SESSION },
    ]) {
      const { cli } = await run(claude, { ...session, ...choice });
      expect([flag(cli.args, '--model'), flag(cli.args, '--effort')]).toEqual(expected);
    }
  });

  it('claude-code: reports what answers, but not for subagents or its own messages', async () => {
    const says = (model: string, parent_tool_use_id: string | null = null) => ({
      out: { type: 'assistant', parent_tool_use_id, message: { model, content: [] } },
    });
    const { events } = await run(claude, {
      transcript: [
        { in: { type: 'user' } },
        { out: { type: 'system', subtype: 'init', session_id: 's', model: 'claude-sonnet-5-6' } },
        ...[says('claude-sonnet-5-6'), says('claude-haiku-5-5', 'task-1'), says('<synthetic>')],
        says('claude-opus-5-6'),
        { out: { type: 'result', subtype: 'success', is_error: false, result: 'done' } },
      ],
    });
    expect(reported(events)).toEqual(['claude-sonnet-5-6', 'claude-opus-5-6']);
  });

  const thread = (model: string) => ({ thread: { id: SESSION }, model });
  const codexTurn = (method: string, model: string, before: object[] = []) => {
    const first = 2 + before.length / 2;
    return [
      { in: { id: 1, method: 'initialize' } },
      { out: { id: 1, result: {} } },
      { in: { method: 'initialized' } },
      ...before,
      { in: { id: first, method } },
      { out: { id: first, result: thread(model) } },
      { in: { id: first + 1, method: 'turn/start' } },
      { out: { id: first + 1, result: { turn: { id: 't' } } } },
      { out: { method: 'model/rerouted', params: { threadId: SESSION, turnId: 't', toModel: 'gpt-other' } } },
      { out: { method: 'model/rerouted', params: { threadId: 'subagent', turnId: 'u', toModel: 'gpt-x' } } },
      {
        out: {
          method: 'turn/completed',
          params: { threadId: SESSION, turn: { id: 't', status: 'completed' } },
        },
      },
    ];
  };

  it('codex: names the model for the thread and the turn, and the effort for the turn', async () => {
    const choice = { model: 'gpt-6.2-sol', reasoningEffort: 'ultra' as const };
    for (const [method, harnessSessionId] of [
      ['thread/start', null],
      ['thread/resume', SESSION],
    ] as const) {
      const transcript = codexTurn(method, 'gpt-6.2-sol');
      const { events, cli } = await run(codex, { transcript, harnessSessionId, ...choice });
      expect(sent(cli.received, method)).toMatchObject({ model: 'gpt-6.2-sol' });
      expect(sent(cli.received, 'turn/start')).toMatchObject({ model: 'gpt-6.2-sol', effort: 'ultra' });
      expect(reported(events)).toEqual(['gpt-6.2-sol', 'gpt-other']);
    }
  });

  it('codex: leaves a new thread alone when nothing is chosen', async () => {
    const { cli } = await run(codex, { transcript: codexTurn('thread/start', 'gpt-6.3-astra') });
    expect(sent(cli.received, 'thread/start')).not.toHaveProperty('model');
    expect(sent(cli.received, 'turn/start')).not.toHaveProperty('model');
    expect(sent(cli.received, 'turn/start')).not.toHaveProperty('effort');
  });

  it('codex: takes a continued thread back to the default, if it can say which that is', async () => {
    const { cli } = await run(codex, { transcript: 'codex-resume', harnessSessionId: SESSION });
    expect(sent(cli.received, 'turn/start')).toMatchObject({ model: 'gpt-6.3-astra' });
    const failing = [
      { in: { id: 2, method: 'model/list' } },
      { out: { id: 2, error: { code: -32603, message: 'no list' } } },
    ];
    const without = await run(codex, {
      transcript: codexTurn('thread/resume', 'gpt-6.2-sol', failing),
      harnessSessionId: SESSION,
    });
    expect(without.events.at(-1)).toMatchObject({ type: 'turn.completed' });
    expect(sent(without.cli.received, 'thread/resume')).not.toHaveProperty('model');
  });

  const offered = {
    models: {
      availableModels: ['neon-high', 'neon-low', 'helium-medium'].map((id) => ({ modelId: id, name: id })),
      currentModelId: 'neon-high',
    },
    configOptions: [{ id: 'model', options: [{ value: 'neon', name: 'Neon' }] }],
  };
  it.each([
    { model: null, effort: null, expected: null },
    // The one that the CLI lists first is what it takes by itself.
    { model: 'neon', effort: null, expected: 'neon-high' },
    { model: 'neon', effort: 'low' as const, expected: 'neon-low' },
    { model: null, effort: 'low' as const, expected: 'neon-low' },
    { model: 'neon-high', effort: null, expected: 'neon-high' },
    { model: 'neon-high', effort: 'low' as const, expected: 'neon-low' },
  ])('antigravity: $model with $effort is $expected', ({ model, effort, expected }) => {
    expect(chosenModel(model, effort, offered)).toBe(expected);
  });

  it('antigravity: refuses what the login does not have, and says what it has', () => {
    expect(() => chosenModel('argon', null, offered)).toThrow('has no model “argon”. It has: Neon.');
    expect(() => chosenModel('neon', 'max', offered)).toThrow(
      'has no effort “max” for the model “neon”. It has: high, low.',
    );
  });

  it('antigravity: names the model for the turn, and reports what its record says', async () => {
    const { events, cli } = await run(agy, {
      transcript: [
        { in: { id: 1 } },
        { out: { id: 1, result: {} } },
        { in: { id: 2 } },
        { out: { id: 2, result: { sessionId: SESSION, ...offered } } },
        { in: { id: 3, method: 'session/set_model' } },
        { out: { id: 3, result: {} } },
        { append: AGY_TOOLS, text: '{}' },
        { in: { id: 4, method: 'session/prompt' } },
        {
          append: `.gemini/antigravity-cli/brain/${SESSION}/.system_generated/logs/transcript.jsonl`,
          text: `${JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'neon-low-2' })}\n`,
        },
        agySays('pong'),
        { out: { id: 4, result: { stopReason: 'end_turn' } } },
      ],
      ...{ model: 'neon', reasoningEffort: 'low' },
    });
    expect(sent(cli.received, 'session/set_model')).toEqual({ sessionId: SESSION, modelId: 'neon-low' });
    expect(reported(events)).toEqual(['neon-low-2']);
  });

  it('antigravity: says which models the login has when it refuses one', async () => {
    const { events } = await run(agy, { transcript: 'antigravity-model-refused', model: 'gemini-helium' });
    expect(events.at(-1)).toEqual({
      type: 'turn.failed',
      error:
        'The Antigravity account of this session has no model “gemini-helium”. It has: Gemini 4 Neon, ' +
        'Gemini 4 Carbon, Gemini 4 Hydrogen, Gemini 4 Argon, Gemini 3.8 Flash, Gemini 3.7 Flash, ' +
        'Gemini 3.6 Flash, Gemini 3.1 Pro.',
    });
  });
});

describe('failures', () => {
  it.each([
    {
      ...claude,
      transcript: 'claude-code-badauth',
      error: 'Failed to authenticate. API Error: 401 OAuth access token is invalid.',
    },
    {
      ...claude,
      transcript: 'claude-code-badresume',
      error: `No conversation found with session ID: ${SESSION}`,
    },
    { ...codex, transcript: 'codex-badkey', error: 'unexpected status 401 Unauthorized' },
    { ...codex, transcript: 'codex-badresume', error: 'Codex: ' },
  ])('$transcript', async ({ transcript, error, ...harness }) => {
    const harnessSessionId = transcript.includes('resume') ? SESSION : null;
    const { events } = await run(harness, { transcript, harnessSessionId });
    expect(events.at(-1)).toMatchObject({
      type: 'turn.failed',
      error: expect.stringContaining(error) as string,
    });
    expect(messages(events)).toEqual([]);
  });

  it('says to sign in again when Google refuses the login of Antigravity', async () => {
    const { events } = await run(agy, {
      transcript: [
        ...agyTurn().slice(0, 3),
        { out: { id: 2, error: { code: -32000, message: 'Authentication required' } } },
      ],
    });
    expect(events.at(-1)).toMatchObject({
      type: 'turn.failed',
      error: expect.stringMatching(/Sign in again under Settings/) as string,
    });
  });

  it('antigravity: an error of the model is a failure, not an answer', async () => {
    const { events } = await run(agy, { transcript: 'antigravity-failure' });
    expect(messages(events)).toEqual([]);
    expect(events.at(-1)).toMatchObject({
      type: 'turn.failed',
      error: expect.stringContaining('Error 403, Message: no access') as string,
    });
    const limited = await run(agy, {
      transcript: agyTurn(
        agySays('\n⚠ agent executor error: Error 429, Message: Quota exceeded, Status: RESOURCE_EXHAUSTED\n'),
        { out: { id: 3, result: { stopReason: 'end_turn' } } },
      ),
    });
    expect(limited.events.at(-1)).toMatchObject({ limit: { window: null, minutes: null, resetsAt: null } });
  });

  it.each(each)('$kind: an early exit is a failure with the end of stderr', async (harness) => {
    const { events } = await run(harness, {
      transcript: [{ stderr: 'loading' }, { stderr: '\u001b[31mout of cheese\u001b[0m' }, { exit: 3 }],
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'turn.failed',
      error: expect.stringMatching(
        /ended without a result \(exit code 3\): loading\nout of cheese$/,
      ) as string,
    });
  });

  it.each(each)('$kind: a missing binary is named, by the turn and by version()', async (harness) => {
    const options = { command: ['/nonexistent/cli'] as [string] };
    const { events } = await run(harness, { transcript: [], harness: options });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      error: expect.stringContaining('is not installed on this machine') as string,
    });
    await expect(harness.create(options).version?.()).rejects.toThrow(HarnessNotInstalledError);
  });

  it.each(each)('$kind: says which login is missing without starting', async ({ create }) => {
    const { events, cli } = await run({ create, secretEnv: { OTHER: 'x' } }, { transcript: [] });
    expect(events).toEqual([
      { type: 'turn.failed', error: expect.stringMatching(/login was provided.*set \w+ or \w+$/) as string },
    ]);
    expect(cli.pid).toBeUndefined();
  });

  it.each(each)('$kind reports its version', async ({ create }) => {
    const command = [process.execPath, join(import.meta.dirname, 'testing/fake-cli.mjs'), 'x', 'y'] as const;
    await expect(create({ command }).version?.()).resolves.toBe('1.2.3');
  });

  it('skips lines that are not JSON objects', async () => {
    const file = join(import.meta.dirname, 'testing/fixtures/claude-code-plain.json');
    const { steps } = JSON.parse(await readFile(file, 'utf8')) as { steps: object[] };
    const noise = [
      'npm warn something',
      '{"type": "result", "subt',
      '42',
      'null',
      '[]',
      '{"type":"unheard_of"}',
    ];
    const { events } = await run(claude, {
      transcript: [...noise.map((raw) => ({ raw })), ...steps.flatMap((step) => [step, { raw: 'noise {' }])],
    });
    expect(messages(events)).toEqual([['pong', true]]);
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed' });
  });
});

describe('a turn in a repository', () => {
  it.each([
    { ...claude, transcript: 'claude-code-plain' },
    { ...codex, transcript: 'codex-plain' },
    { ...agy, transcript: 'antigravity-stream' },
  ])(
    '$transcript starts there, knows about it, and finds the commands of the platform',
    async ({ transcript, ...harness }) => {
      const stateDir = await mkdtemp(join(tmpdir(), 'yoke-state-'));
      try {
        const { cli, workdir } = await run(harness, {
          ...{ transcript, stateDir, toolPath: ["/work/it's/bin"], note: 'The repository is here.' },
          repository: { 'README.md': 'The web shop' },
        });
        expect(cli.cwd.endsWith(workdir)).toBe(true);
        expect(cli.path.split(':')[0]).toBe("/work/it's/bin");
        // Nothing of the platform or the harness lands between the files of the repository.
        expect(await readdir(workdir)).toEqual(['README.md']);
        const profile = cli.files['.profile'];
        expect(profile?.content).toBe(`PATH='/work/it'\\''s/bin':"$PATH"\nexport PATH\n`);
        const received = JSON.stringify(cli.received);
        expect(received).toContain(JSON.stringify('The repository is here.\n\nthe message').slice(1, -1));
        // Where the protocol names a directory of its own, it is the same one.
        for (const [, named] of received.matchAll(/"cwd":"([^"]*)"/g)) expect(named).toBe(workdir);
      } finally {
        await rm(stateDir, { recursive: true, force: true });
      }
    },
  );
});

describe('isolation', () => {
  it.each([
    {
      ...claude,
      transcript: 'claude-code-plain',
      passed: ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'MCP_TOOL_TIMEOUT'],
    },
    { ...codex, transcript: 'codex-plain', passed: [] },
    {
      ...agy,
      transcript: 'antigravity-stream',
      passed: ['AGY_CLI_DISABLE_AUTO_UPDATE', 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE'],
    },
  ])(
    '$transcript gets only declared variables and its own home',
    async ({ transcript, passed, ...harness }) => {
      const secretEnv = { ...harness.secretEnv, DECLARED: 'declared-value' };
      const { cli, workdir } = await run({ ...harness, secretEnv }, { transcript });
      expect(cli.envNames).toEqual(['DECLARED', 'HOME', 'PATH', ...passed].sort());
      expect(cli.cwd.endsWith(workdir)).toBe(true);
      const config = Object.values(cli.files).map(({ content }) => content);
      expect(config.join('\n')).toContain('http://127.0.0.1:8717/mcp');
      expect(cli.args.join(' ')).not.toContain('declared-value');
      expect(Object.values(cli.files).every(({ mode }) => mode === '600')).toBe(true);
    },
  );

  it.each([
    { ...codex, transcript: 'codex-plain', path: '.codex/auth.json', content: AUTH_JSON },
    { ...codex, transcript: 'codex-badkey', path: '.codex/auth.json', content: AUTH_JSON },
    {
      ...codex,
      secretEnv: { OPENAI_API_KEY: 'synthetic-key' },
      transcript: 'codex-plain',
      path: '.codex/auth.json',
      content: '{"OPENAI_API_KEY":"synthetic-key"}',
    },
    {
      ...agy,
      transcript: 'antigravity-stream',
      path: '.gemini/antigravity-cli/antigravity-oauth-token-unified',
      content: AGY_TOKEN,
    },
  ])(
    '$transcript: the login file exists during the turn only',
    async ({ transcript, path, content, ...harness }) => {
      const { cli, workdir } = await run(harness, { transcript });
      expect(cli.files[path]).toEqual({ mode: '600', content });
      const left = await readdir(workdir, { recursive: true, withFileTypes: true });
      for (const entry of left.filter((item) => item.isFile())) {
        expect(await readFile(join(entry.parentPath, entry.name), 'utf8')).not.toContain('synthetic-');
        expect(entry.name).not.toMatch(/^auth\.json$|oauth-token/);
      }
    },
  );

  it.each([
    { ...claude, transcript: 'claude-code-plain', path: 'yoke-mcp.json' },
    { ...codex, transcript: 'codex-plain', path: '.codex/config.toml' },
    { ...agy, transcript: 'antigravity-stream', path: '.gemini/config/mcp_config.json' },
  ])(
    '$path holds the token of the gateway during the turn only',
    async ({ transcript, path, ...harness }) => {
      const gatewayUrl = 'http://gateway.test/mcp?token=synthetic-gateway-token';
      const { cli, workdir } = await run(harness, { transcript, gatewayUrl });
      expect(cli.files[path]).toMatchObject({
        mode: '600',
        content: expect.stringContaining(gatewayUrl) as string,
      });
      expect(cli.args.join(' ')).not.toContain('synthetic-gateway-token');
      // Without a login the CLI is never started, and the file is removed all the same.
      const { workdir: refused } = await run({ ...harness, secretEnv: {} }, { transcript, gatewayUrl });
      for (const dir of [workdir, refused]) {
        const left = await readdir(dir, { recursive: true, withFileTypes: true });
        for (const entry of left.filter((item) => item.isFile())) {
          const content = await readFile(join(entry.parentPath, entry.name), 'utf8');
          expect(content).not.toContain('synthetic-gateway-token');
        }
      }
    },
  );

  it('gives a person all the time to answer that the gateway gives them', async () => {
    const { cli } = await run(codex, { transcript: 'codex-plain' });
    expect(cli.files['.codex/config.toml']?.content).toContain('tool_timeout_sec = 604800');
    // Milliseconds, which Node's timers only take up to 32 bits.
    expect(CONNECTOR_CALL_LIMIT_SECONDS * 1000).toBeLessThan(2 ** 31);
  });

  it('counts every field of a login as secret, except the declared identifiers', () => {
    const authJson = JSON.stringify({
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: 'synthetic-openai-api-key',
      account_id: 'the same name at another path',
      tokens: {
        id_token: 'synthetic-id-token-value',
        access_token: 'synthetic-access-token-value',
        refresh_token: 'synthetic-refresh-token-value',
        account_id: '00000000-0000-4000-8000-00000000000a',
        added_later: ['synthetic-future-token-value'],
      },
    });
    expect(
      secretValues({ YOKE_CODEX_AUTH_JSON: authJson, OTHER: 'plain-secret' }, CODEX_IDENTIFIERS),
    ).toEqual([
      'synthetic-openai-api-key',
      'the same name at another path',
      'synthetic-id-token-value',
      'synthetic-access-token-value',
      'synthetic-refresh-token-value',
      'synthetic-future-token-value',
      'plain-secret',
    ]);
  });

  it('codex redacts tokens but not the account ID', async () => {
    const accountId = '00000000-0000-4000-8000-00000000000a';
    const token = 'synthetic-access-token-value';
    const login = JSON.stringify({ tokens: { access_token: token, account_id: accountId } });
    const { events } = await run(
      { ...codex, secretEnv: { YOKE_CODEX_AUTH_JSON: login } },
      { transcript: [{ stderr: `${accountId} ${token} ${login}` }, { exit: 1 }] },
    );
    expect(events.at(-1)).toMatchObject({
      error: expect.stringMatching(new RegExp(`: ${accountId} \\[redacted\\] \\[redacted\\]$`)) as string,
    });
  });

  it.each(each)('$kind never emits a secret', async ({ kind, create }) => {
    const plain = 'synthetic-plain-secret';
    const nested = 'synthetic-nested-secret-value';
    const json = JSON.stringify({ tokens: { access_token: nested } });
    const login = {
      'claude-code': { CLAUDE_CODE_OAUTH_TOKEN: nested },
      codex: { YOKE_CODEX_AUTH_JSON: json },
      antigravity: { YOKE_AGY_TOKEN: json },
    }[kind] as Record<string, string>;
    const leak = `${plain} and ${nested}`;
    const claudeDelta = (text: string) => ({
      out: {
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
      },
    });
    const note = (method: string, params: object) => ({
      out: { method, params: { threadId: 's', ...params } },
    });
    const item = {
      type: 'mcpToolCall',
      id: 'c',
      server: 'yoke',
      tool: 't',
      arguments: { leak },
      status: 'failed',
    };
    const transcript = {
      'claude-code': [
        ...[claudeDelta('see synthetic-pl'), claudeDelta('ain-sec'), claudeDelta('ret ok synth')],
        {
          out: {
            type: 'assistant',
            message: {
              content: [
                { type: 'text', text: leak },
                { type: 'tool_use', id: 'c', name: 'Bash', input: { leak } },
              ],
            },
          },
        },
        {
          out: {
            type: 'user',
            message: { content: [{ type: 'tool_result', tool_use_id: 'c', content: leak }] },
          },
        },
      ],
      codex: [
        ...[{ in: { id: 1 } }, { out: { id: 1, result: {} } }, { in: {} }, { in: { id: 2 } }],
        ...[{ out: { id: 2, result: { thread: { id: 's' } } } }, { in: { id: 3 } }],
        ...['see synthetic-pl', 'ain-sec', 'ret ok synth'].map((delta) =>
          note('item/agentMessage/delta', { delta }),
        ),
        note('item/completed', { item: { type: 'agentMessage', id: 'm', text: leak } }),
        note('item/completed', { item: { ...item, error: { message: leak } } }),
      ],
      antigravity: agyTurn(
        ...['see synthetic-pl', 'ain-sec', 'ret ok synth'].map(agySays),
        agyUpdate('tool_call', { toolCallId: 'c', name: 'x', rawInput: { leak }, status: 'in_progress' }),
        agyUpdate('tool_call_update', { toolCallId: 'c', name: 'x', status: 'failed', rawOutput: leak }),
      ),
    }[kind];
    const { events } = await run(
      { create, secretEnv: { ...login, OTHER: plain } },
      { transcript: [...(transcript ?? []), { stderr: `token ${leak}` }, { exit: 1 }] },
    );
    const text = JSON.stringify(events);
    expect(text).not.toContain(plain);
    expect(text).not.toContain(nested);
    expect(deltas(events)).toMatch(/^see \[redacted\] ok synth/);
    expect(ofType(events, 'tool.requested')[0]?.args).toEqual({ leak: '[redacted] and [redacted]' });
    expect(events.at(-1)).toMatchObject({
      type: 'turn.failed',
      error: expect.stringContaining('token [redacted] and [redacted]') as string,
    });
  });
});
