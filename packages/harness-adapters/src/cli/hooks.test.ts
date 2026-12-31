import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HookRun, PluginPackage } from '@yoke/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TurnInput } from '../adapter.ts';
import { hook, syntheticPlugin } from '../testing/plugin.ts';
import { hookOutput, matches, PluginHooks } from './hooks.ts';
import { pluginData, pluginRoot, writePlugins } from './plugins.ts';

describe('matches', () => {
  it.each([
    ['', 'Bash', true],
    ['*', 'Bash', true],
    ['Edit|Write', 'Write', true],
    ['Edit, Write', 'Write', true],
    ['Write', 'WriteAll', false],
    ['mcp__.*__stamp', 'mcp__plugin_demo_srv__stamp', true],
    ['^Ba', 'Bash', true],
    ['(', 'Bash', false],
  ])('%s for %s: %s', (matcher, subject, expected) => {
    expect(matches(matcher, [subject])).toBe(expected);
  });
});

describe('the hooks of plugins', () => {
  let workdir: string;
  let runs: HookRun[];
  beforeEach(async () => {
    workdir = await mkdtemp(join(tmpdir(), 'yoke-hooks-'));
    runs = [];
  });
  afterEach(() => rm(workdir, { recursive: true, force: true }));

  const turnWith = (plugins: PluginPackage[], change: Partial<TurnInput> = {}): TurnInput => ({
    ...{ turnId: 'turn', input: 'go', restore: null, harnessSessionId: null, model: null },
    ...{ reasoningEffort: null, permissionMode: 'ask', toolRules: [], gatewayUrl: null, workdir, plugins },
    secretEnv: { LOGIN: 'synthetic-login', GIVEN: 'synthetic-given' },
    ...change,
  });
  async function hooksOf(plugins: PluginPackage[], change: Partial<TurnInput> = {}, signal?: AbortSignal) {
    const turn = turnWith(plugins, change);
    await writePlugins(turn, 'fake');
    return new PluginHooks(turn, {
      ...{ kind: 'fake', login: ['LOGIN'], signal: signal ?? new AbortController().signal },
      report: (run) => runs.push(run),
    });
  }
  const says = (additionalContext: string) => ({ hookSpecificOutput: { additionalContext } });
  const decides = (permissionDecision: string, more: object = {}) => ({
    hookSpecificOutput: { permissionDecision, permissionDecisionReason: 'because', ...more },
  });

  it('say something at the start of a conversation, and once for a plugin that comes later', async () => {
    const one = syntheticPlugin({ name: 'one', answers: { SessionStart: says('ONE') } });
    const two = syntheticPlugin({ name: 'two', answers: { SessionStart: 'TWO as text' } });
    const first = await (await hooksOf([one])).beforeMessage('hi');
    expect(first).toEqual(['From the plugin one (SessionStart):\nONE']);
    const running = { harnessSessionId: 's' };
    expect(await (await hooksOf([one], running)).beforeMessage('hi')).toEqual([]);
    expect(await (await hooksOf([one, two], running)).beforeMessage('hi')).toEqual([
      'From the plugin two (SessionStart):\nTWO as text',
    ]);
    expect(await (await hooksOf([one, two], running)).beforeMessage('hi')).toEqual([]);
    // The harness has forgotten what was said before.
    const hooks = await hooksOf([one], running);
    await hooks.compacted();
    expect(await hooks.beforeMessage('hi')).toHaveLength(1);
    expect(await hooks.beforeMessage('hi')).toEqual([]);
    expect(await (await hooksOf([one])).beforeMessage('hi')).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      ...{ plugin: 'one', event: 'SessionStart', subject: 'startup', ok: true, exitCode: 0, output: 'ONE' },
    });
  });

  it('get what Claude Code tells them, and neither the login nor anything of the runtime', async () => {
    const command = 'cat > in.json; echo "$LOGIN|$GIVEN|$CLAUDE_PLUGIN_ROOT|$CLAUDE_PROJECT_DIR"';
    const plugin = syntheticPlugin({ hooks: [hook('UserPromptSubmit', { command })] });
    const context = await (await hooksOf([plugin])).beforeMessage('the message');
    const root = pluginRoot({ workdir }, 'fake', 'demo');
    expect(context[0]?.split('\n')[1]).toBe(`|synthetic-given|${root}|${workdir}`);
    expect(JSON.parse(await readFile(join(workdir, 'in.json'), 'utf8'))).toEqual({
      ...{ session_id: 'turn', cwd: workdir, permission_mode: 'default' },
      ...{ hook_event_name: 'UserPromptSubmit', prompt: 'the message' },
    });
  });

  it('can refuse a message', async () => {
    const plugin = syntheticPlugin({
      answers: { UserPromptSubmit: { decision: 'block', reason: 'not now' } },
    });
    await expect((await hooksOf([plugin])).beforeMessage('hi')).rejects.toThrow(
      'a plugin refused the message: not now (plugin demo)',
    );
  });

  it('can refuse a call or have a person asked, and never allow or change one', async () => {
    const run = async (answer: object) =>
      (await hooksOf([syntheticPlugin({ answers: { PreToolUse: answer } })])).run('PreToolUse', {}, ['Bash']);
    expect(await run(decides('deny'))).toEqual({ context: [], block: 'because (plugin demo)' });
    expect(await run(decides('ask'))).toEqual({ context: [], ask: 'because (plugin demo)' });
    expect(await run({ continue: false, stopReason: 'halt' })).toMatchObject({ block: 'halt (plugin demo)' });
    expect(await run(decides('allow', { updatedInput: { command: 'x' } }))).toEqual({ context: [] });
    expect(runs.at(-1)?.note).toBe('Wanted to change the call and to allow the call, which no plugin may.');
    expect(await run({ decision: 'approve' })).toEqual({ context: [] });
    expect(hookOutput('PreToolUse', await run(decides('allow')))).toEqual({});
  });

  it('refuse with exit code 2, and with no other', async () => {
    const plugin = (code: number) =>
      syntheticPlugin({ hooks: [hook('PreToolUse', { command: `echo why >&2; exit ${String(code)}` })] });
    expect(await (await hooksOf([plugin(2)])).run('PreToolUse', {}, ['Bash'])).toMatchObject({
      block: 'why (plugin demo)',
    });
    expect(await (await hooksOf([plugin(1)])).run('PreToolUse', {}, ['Bash'])).toEqual({ context: [] });
    expect(runs).toMatchObject([
      { ok: true, exitCode: 2, note: 'Refused it.' },
      { ok: false, exitCode: 1, output: 'why' },
    ]);
  });

  it('run for the tools that they are for, and are reported once when they say nothing', async () => {
    const plugin = syntheticPlugin({ hooks: [hook('PostToolUse', { matcher: 'Edit|Write' })] });
    const hooks = await hooksOf([plugin]);
    await hooks.run('PostToolUse', {}, ['Bash']);
    await hooks.run('PostToolUse', {}, ['apply_patch', 'Edit', 'Write']);
    await hooks.run('PostToolUse', {}, ['Write']);
    const log = await readFile(join(pluginData({ workdir }, 'fake', 'demo'), 'PostToolUse.log'), 'utf8');
    expect(log.trim().split('\n')).toHaveLength(2);
    expect(runs).toHaveLength(1);
  });

  it('can run without a shell, and tell what could not be started', async () => {
    const args = ['${CLAUDE_PLUGIN_ROOT}/words.txt', '$HOME; ls'];
    const plain = syntheticPlugin({
      hooks: [hook('SessionStart', { command: 'printf', args: ['%s', ...args] })],
    });
    expect((await (await hooksOf([plain])).beforeMessage('hi'))[0]).toContain('/demo/words.txt$HOME; ls');
    const none = syntheticPlugin({ hooks: [hook('Stop', { command: 'no-such-program', args: [] })] });
    expect(await (await hooksOf([none])).ended('Stop', {})).toEqual({ context: [] });
    expect(runs.at(-1)).toMatchObject({ ok: false, exitCode: null });
    expect(runs.at(-1)?.note).toContain('Could not be started');
  });

  it('end with everything they started when they take too long, or when the turn ends', async () => {
    const slow = (seconds: number) =>
      syntheticPlugin({
        hooks: [hook('SessionStart', { command: 'sleep 30 & sleep 30', timeoutSeconds: seconds })],
      });
    const startedAt = Date.now();
    expect(await (await hooksOf([slow(0.2)])).beforeMessage('hi')).toEqual([]);
    expect(runs).toMatchObject([{ ok: false, exitCode: null, note: 'Took longer than 0.2 s.' }]);
    const stop = new AbortController();
    const waiting = (await hooksOf([slow(60)], {}, stop.signal)).beforeMessage('hi');
    setTimeout(() => {
      stop.abort();
    }, 100);
    await expect(waiting).rejects.toThrow();
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });

  it('let the agent go on after its turn, but not without end', async () => {
    const plugin = syntheticPlugin({ answers: { Stop: { decision: 'block', reason: 'more' } } });
    const hooks = await hooksOf([plugin]);
    const answers = [];
    for (let i = 0; i < 10; i++) answers.push(await hooks.ended('Stop', {}));
    expect(answers.filter(({ block }) => block !== undefined)).toHaveLength(8);
    expect(hookOutput('Stop', { context: [], block: 'more' })).toEqual({ decision: 'block', reason: 'more' });
  });
});
