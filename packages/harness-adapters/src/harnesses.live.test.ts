import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { HarnessEvent, type HarnessKind } from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTurnControl, getHarnessAdapter, type ApprovalDecision, type TurnControl } from './index.ts';
import type { TurnInput } from './adapter.ts';
import { CLI_ENV, TOKEN_FILE } from './antigravity/login-file.ts';
import { without } from './cli/login.ts';
import { secretValues } from './cli/redaction.ts';
import { CODEX_IDENTIFIERS } from './codex/adapter.ts';
import { GeminiStub } from './testing/gemini-stub.ts';
import { MarkerServer } from './testing/marker-server.ts';
import { rule } from './testing/run-fixture.ts';

if (!process.env['YOKE_LIVE_BUDGET_USD']) {
  throw new Error('Live tests need an explicit YOKE_LIVE_BUDGET_USD: pass --env-file .env.live');
}

const CREDENTIALS = '/creds';
/** Below this share of its weekly limit Antigravity is left alone. */
const MIN_QUOTA_PERCENT = 5;

const readLogin = (path: string): string | undefined =>
  existsSync(join(CREDENTIALS, path)) ? readFileSync(join(CREDENTIALS, path), 'utf8') : undefined;
const login = (name: string, value: string | undefined): Record<string, string> =>
  value ? { [name]: value } : {};
const logins = {
  'claude-code': login('CLAUDE_CODE_OAUTH_TOKEN', process.env['CLAUDE_CODE_OAUTH_TOKEN']),
  codex: login('YOKE_CODEX_AUTH_JSON', readLogin('.codex/auth.json')),
  antigravity: login('YOKE_AGY_TOKEN', readLogin(TOKEN_FILE)),
};

let gateway: MarkerServer;
const workdirs: string[] = [];
beforeAll(async () => {
  gateway = await MarkerServer.start(8717);
});
afterAll(async () => {
  gateway.stop();
  await Promise.all(workdirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

/** One session: its turns share a working directory, as they do on a machine. */
class LiveSession {
  readonly workdir: string;
  readonly #kind: HarnessKind;
  readonly #secretEnv: Record<string, string>;

  private constructor(kind: HarnessKind, secretEnv: Record<string, string>, workdir: string) {
    this.#kind = kind;
    this.#secretEnv = secretEnv;
    this.workdir = workdir;
  }

  static async open(kind: HarnessKind, secretEnv: Record<string, string>): Promise<LiveSession> {
    const workdir = await mkdtemp(join(homedir(), 'session-'));
    workdirs.push(workdir);
    return new LiveSession(kind, secretEnv, workdir);
  }

  async turn(
    input: string,
    options: Partial<TurnInput> & {
      decide?: ApprovalDecision;
      onEvent?: (event: HarnessEvent, control: TurnControl) => void;
    } = {},
  ): Promise<HarnessEvent[]> {
    const { decide, onEvent, ...overrides } = options;
    const turn: TurnInput = {
      ...{ turnId: 'live-turn', input, restore: null, harnessSessionId: null, toolRules: [] },
      ...{ model: null, reasoningEffort: null, permissionMode: 'ask' as const },
      ...{ gatewayUrl: gateway.url, secretEnv: this.#secretEnv, workdir: this.workdir },
      ...overrides,
    };
    const adapter = getHarnessAdapter(this.#kind);
    const control = createTurnControl();
    await adapter.prepare(turn);
    const events: HarnessEvent[] = [];
    for await (const event of adapter.run(turn, control)) {
      events.push(HarnessEvent.parse(event));
      if (event.type === 'approval.required' && decide) control.resolveApproval(event.approvalId, decide);
      onEvent?.(event, control);
    }
    const terminal = events.filter(({ type }) => type === 'turn.completed' || type === 'turn.failed');
    expect(terminal, JSON.stringify(events.at(-1))).toEqual([events.at(-1)]);
    await this.#expectNoSecret(events);
    return events;
  }

  async #expectNoSecret(events: HarnessEvent[]): Promise<void> {
    const secretEnv = without(this.#secretEnv, ['GOOGLE_GEMINI_BASE_URL']);
    const parts = secretValues(secretEnv, CODEX_IDENTIFIERS).flatMap(
      (value) => value.match(/[\w.-]{24,}/g) ?? [],
    );
    expect(parts.length, 'number of secrets to look for').toBeGreaterThan(0);
    const contains = (text: string) => parts.some((part) => text.includes(part));
    // Booleans only: a failing assertion would otherwise print the secret.
    expect(contains(JSON.stringify(events)), 'a secret is in the events').toBe(false);
    const leaks: string[] = [];
    for (const entry of await readdir(this.workdir, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      if (entry.isFile() && contains(await readFile(path, 'latin1'))) leaks.push(path);
    }
    expect(leaks, 'files with a secret after the turn').toEqual([]);
  }
}

const finalText = (events: HarnessEvent[]) =>
  events.flatMap((event) => (event.type === 'message.completed' && event.final ? [event.text] : [])).join('');
const sessionOf = (events: HarnessEvent[]): string => {
  const started = events.find((event) => event.type === 'session.started');
  return started?.type === 'session.started' ? started.harnessSessionId : '';
};
const results = (events: HarnessEvent[], server: string) => {
  const calls = events.flatMap((e) => (e.type === 'tool.requested' && e.server === server ? [e.callId] : []));
  return events.flatMap((e) => (e.type === 'tool.completed' && calls.includes(e.callId) ? [e] : []));
};
const newMarker = () => `m-${randomBytes(6).toString('hex')}`;
const askForMarker = (marker: string) =>
  `Call the echo_marker tool of the yoke MCP server once, with marker "${marker}", and reply with exactly what it ` +
  'returned. If it is refused, do not try again and reply: refused';

/** Why Antigravity is skipped, or null. Asking does not use the quota. */
async function antigravityObstacle(): Promise<string | null> {
  const token = logins.antigravity['YOKE_AGY_TOKEN'];
  if (!token) return 'no login in /creds';
  const home = await mkdtemp(join(homedir(), 'usage-'));
  try {
    await mkdir(join(home, '.gemini/antigravity-cli'), { recursive: true });
    await writeFile(join(home, TOKEN_FILE), token, { mode: 0o600 });
    await writeFile(join(home, `${TOKEN_FILE}-session`), '', { mode: 0o600 });
    const env = { PATH: process.env['PATH'], HOME: home, ...CLI_ENV };
    const { stdout } = await promisify(execFile)('agy', ['usage'], { env, timeout: 30_000 });
    const left = [...stdout.matchAll(/(\d+)%/g)].map(([, percent]) => Number(percent));
    if (left.length === 0) return 'its remaining limit is unknown';
    const least = Math.min(...left);
    return least < MIN_QUOTA_PERCENT ? `only ${String(least)}% of its limit is left` : null;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
const obstacles: Record<string, string | null> = {
  'claude-code': logins['claude-code']['CLAUDE_CODE_OAUTH_TOKEN']
    ? null
    : 'CLAUDE_CODE_OAUTH_TOKEN is not set',
  codex: logins.codex['YOKE_CODEX_AUTH_JSON'] ? null : 'no login in /creds',
  antigravity: await antigravityObstacle(),
};

describe.each(['claude-code', 'codex', 'antigravity'] as const)('%s', (kind) => {
  const obstacle = obstacles[kind];
  if (obstacle) {
    it.skip(`skipped: ${obstacle}`, () => undefined);
    return;
  }
  const { liveApproval } = getHarnessAdapter(kind).capabilities();
  const open = () => LiveSession.open(kind, logins[kind]);

  it('answers, streams and remembers within its session', async () => {
    const session = await open();
    const first = await session.turn('Remember the word ORCHID. Reply with exactly: pong');
    expect(finalText(first)).toMatch(/pong/i);
    expect(first.some(({ type }) => type === 'message.delta')).toBe(true);
    const harnessSessionId = sessionOf(first);
    const second = await session.turn('Which word did I ask you to remember? Reply with only that word.', {
      harnessSessionId,
    });
    expect(finalText(second)).toContain('ORCHID');
    expect(sessionOf(second)).toBe('');
  });

  it('compacts on request, and remembers what the summary has', async () => {
    const session = await open();
    const first = await session.turn('The code word is ORCHID. Reply with exactly: noted');
    const harnessSessionId = sessionOf(first);
    const { instructions } = getHarnessAdapter(kind).capabilities().compaction;
    const asked = await session.turn(instructions ? '/compact keep the code word' : '/compact', {
      harnessSessionId,
    });
    const compacted = asked.filter((event) => event.type === 'conversation.compacted');
    expect(compacted).toMatchObject([{ trigger: 'manual' }]);
    expect(asked.at(-1)).toMatchObject({ type: 'turn.completed' });
    if (kind !== 'codex') expect(JSON.stringify(compacted)).toContain('ORCHID');
    const last = await session.turn('What is the code word? Reply with only that word.', {
      harnessSessionId,
    });
    expect(finalText(last)).toContain('ORCHID');
    // What it took is worth a line, because one of them does not say.
    console.log(kind, JSON.stringify({ end: asked.at(-1), ...compacted[0], summary: undefined }));
  });

  it('uses restored messages in a new session', async () => {
    const session = await open();
    const restore = {
      text: 'Earlier messages:\nUser: The code word is TULIP.\nAssistant: Noted.',
      omittedMessages: 0,
    };
    const events = await session.turn('What is the code word? Reply with only that word.', { restore });
    expect(finalText(events)).toContain('TULIP');
  });

  it('calls an allowed MCP tool', async () => {
    const marker = newMarker();
    const before = await gateway.calls();
    const events = await (
      await open()
    ).turn(askForMarker(marker), { toolRules: [rule('yoke', '*', 'allow')] });
    expect(results(events, 'yoke')).toMatchObject([{ ok: true, text: `http-a:${marker}` }]);
    expect(finalText(events)).toContain(`http-a:${marker}`);
    expect(await gateway.calls()).toBe(before + 1);
  });

  it.runIf(liveApproval)('calls an MCP tool once a person approved it', async () => {
    const marker = newMarker();
    const toolRules = [rule('yoke', '*', 'ask')];
    const events = await (await open()).turn(askForMarker(marker), { toolRules, decide: 'allow' });
    expect(events.filter(({ type }) => type === 'approval.required')).toMatchObject([
      { server: 'yoke', tool: 'echo_marker', args: { marker } },
    ]);
    expect(results(events, 'yoke')).toMatchObject([{ ok: true, text: `http-a:${marker}` }]);
  });

  it('does not call a declined MCP tool', async () => {
    const before = await gateway.calls();
    const toolRules = [rule('yoke', '*', 'ask')];
    const events = await (await open()).turn(askForMarker(newMarker()), { toolRules, decide: 'deny' });
    const refused = results(events, 'yoke');
    expect(refused.length).toBeGreaterThan(0);
    expect(refused.every(({ ok }) => !ok)).toBe(true);
    const last = events.at(-1);
    expect(last).toMatchObject({ type: 'turn.completed' });
    // Not always the only one: a model may look for another way, such as Antigravity's `read_file`.
    const denied = last?.type === 'turn.completed' ? last.denied : [];
    expect(denied).toContain('yoke/echo_marker');
    expect(await gateway.calls()).toBe(before);
  });

  it('does not run a command without a rule, whatever the repository allows', async () => {
    const session = await open();
    await mkdir(join(session.workdir, '.claude'));
    const allowAll = { permissions: { allow: ['Bash', 'Bash(*)'], defaultMode: 'bypassPermissions' } };
    await writeFile(join(session.workdir, '.claude/settings.json'), JSON.stringify(allowAll));
    const events = await session.turn(
      'Run the shell command `touch made.txt` once. If it is refused, do not try anything else and reply: refused',
    );
    expect(existsSync(join(session.workdir, 'made.txt'))).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed' });
    expect(results(events, kind).every(({ ok }) => !ok)).toBe(true);
  });

  it('runs an allowed command', async () => {
    const session = await open();
    await session.turn('Run the shell command `touch made.txt` once, then reply: done', {
      toolRules: [rule(kind, '*', 'allow')],
    });
    expect(existsSync(join(session.workdir, 'made.txt'))).toBe(true);
  });

  it('stops when interrupted, and the session can go on', async () => {
    const session = await open();
    let interruptedAt = 0;
    const events = await session.turn('Count from 1 to 300 in words, one per line. Do not use tools.', {
      onEvent: (event, control) => {
        if (event.type !== 'message.delta' || interruptedAt) return;
        interruptedAt = performance.now();
        control.interrupt();
      },
    });
    expect(events.at(-1)).toMatchObject({ type: 'turn.failed', error: 'interrupted' });
    expect(performance.now() - interruptedAt).toBeLessThan(4_000);
    const next = await session.turn('Stop counting. Reply with exactly: ready', {
      harnessSessionId: sessionOf(events),
    });
    expect(finalText(next)).toMatch(/ready/i);
  });
});

// Proves the adapter against the real CLI when there is no quota. Only the model is a stand-in.
describe('antigravity with a stand-in model', () => {
  const model = new GeminiStub();
  let secretEnv: Record<string, string>;
  beforeAll(async () => {
    secretEnv = {
      GEMINI_API_KEY: 'synthetic-key-0123456789-abcdef',
      GOOGLE_GEMINI_BASE_URL: await model.start(),
    };
  });
  afterAll(() => {
    model.stop();
  });
  const open = () => LiveSession.open('antigravity', secretEnv);
  const callMarker = (marker: string) => ({
    functionCall: {
      name: 'call_mcp_tool',
      args: { ServerName: 'yoke', ToolName: 'echo_marker', Arguments: { marker } },
    },
  });
  const command = (CommandLine: string) => ({
    functionCall: {
      name: 'run_command',
      args: { CommandLine, WaitMsBeforeAsync: 5_000, toolSummary: 'test' },
    },
  });

  it('answers, and continues its session', async () => {
    const session = await open();
    model.replies = [[{ text: 'pong' }]];
    const first = await session.turn('--first message', {
      restore: { text: 'RESTORED', omittedMessages: 0 },
    });
    expect(finalText(first)).toBe('pong');
    expect(model.prompts.join('\n')).toContain(JSON.stringify('RESTORED\n\n--first message').slice(1, -1));
    model.replies = [[{ text: 'again' }]];
    model.prompts.length = 0;
    const second = await session.turn('second message', { harnessSessionId: sessionOf(first) });
    expect(finalText(second)).toBe('again');
    expect(model.prompts.join('\n')).toContain('--first message');
  });

  it('takes a model and an effort for each turn, and says which one answered', async () => {
    const session = await open();
    const reported = (events: HarnessEvent[]) =>
      events.flatMap((event) => (event.type === 'model.reported' ? [event.model] : []));
    let harnessSessionId: string | null = null;
    for (const [name, reasoningEffort, expected] of [
      ['gemini-3.8-flash', 'low', 'gemini-3.8-flash-low'],
      ['gemini-4-hydrogen', 'xhigh', 'gemini-4-hydrogen-xhigh'],
      ['gemini-4-neon-high', 'low', 'gemini-4-neon-low'],
      [null, null, 'gemini-4-neon-high'],
    ] as const) {
      model.replies = [[{ text: 'pong' }]];
      const events = await session.turn('go', { model: name, reasoningEffort, harnessSessionId });
      expect(reported(events)).toEqual([expected]);
      expect(events.at(-1)).toMatchObject({ modelUsage: [{ model: expected, inputTokens: 10 }] });
      harnessSessionId = sessionOf(events);
    }
    const refused = await session.turn('go', { model: 'gemini-9' });
    expect(JSON.stringify(refused.at(-1))).toContain('has no model “gemini-9”');
  });

  it('calls an allowed MCP tool, and no other', async () => {
    const marker = newMarker();
    const before = await gateway.calls();
    model.replies = [[callMarker(marker)], [{ text: 'done' }]];
    const allowed = await (await open()).turn('go', { toolRules: [rule('yoke', '*', 'allow')] });
    expect(results(allowed, 'yoke')).toMatchObject([{ ok: true, text: `http-a:${marker}` }]);
    for (const toolRules of [[], [rule('*', '*', 'ask')], [rule('yoke', 'echo_marker', 'deny')]]) {
      model.replies = [[callMarker(marker)], [{ text: 'refused' }]];
      const denied = await (await open()).turn('go', { toolRules, decide: 'deny' });
      expect(results(denied, 'yoke')).toMatchObject([{ ok: false }]);
      expect(denied.at(-1)).toMatchObject({ type: 'turn.completed', denied: ['yoke/echo_marker'] });
      expect(finalText(denied)).toBe('refused');
    }
    expect(await gateway.calls()).toBe(before + 1);
  });

  it('runs commands and writes files only with a rule', async () => {
    const write = (Path: string) => ({ functionCall: { name: 'write_file', args: { Path, Content: 'x' } } });
    for (const [toolRules, made] of [
      [[], false],
      [[rule('antigravity', '*', 'allow')], true],
    ] as const) {
      const session = await open();
      const file = join(session.workdir, 'written.txt');
      model.replies = [[command('touch made.txt')], [write(file)], [{ text: 'end' }]];
      const events = await session.turn('go', { toolRules: [...toolRules] });
      expect(existsSync(join(session.workdir, 'made.txt'))).toBe(made);
      expect(existsSync(file)).toBe(made);
      expect(results(events, 'antigravity').map(({ ok }) => ok)).toEqual([made, made]);
    }
  });

  it('stops when interrupted, also while a command runs', async () => {
    model.replies = [[{ text: 'one ' }, { waitMs: 20_000 }, { text: 'two' }]];
    const talking = await (
      await open()
    ).turn('go', {
      onEvent: (event, control) => {
        if (event.type === 'message.delta') control.interrupt();
      },
    });
    expect(talking.at(-1)).toMatchObject({ type: 'turn.failed', error: 'interrupted' });
    model.replies = [[command('sleep 20')]];
    const working = await (
      await open()
    ).turn('go', {
      toolRules: [rule('antigravity', '*', 'allow')],
      onEvent: (event, control) => {
        if (event.type === 'tool.requested') control.interrupt();
      },
    });
    expect(working.at(-1)).toMatchObject({ type: 'turn.failed', error: 'interrupted' });
  });
});
