// Plugins with the real CLIs, for every harness alike. Only the model is a stand-in, so this needs neither an
// account nor a budget, but an image with the CLIs in it.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { HarnessEvent, type PluginPackage, type ToolRule } from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ApprovalDecision, createTurnControl } from './index.ts';
import { type Call, type Stand, STANDS } from './testing/cli-stands.ts';
import { syntheticPlugin } from './testing/plugin.ts';
import { rule } from './testing/run-fixture.ts';

const ofType = <T extends HarnessEvent['type']>(events: HarnessEvent[], type: T) =>
  events.filter((event): event is Extract<HarnessEvent, { type: T }> => event.type === type);
const context = (additionalContext: string) => ({ hookSpecificOutput: { additionalContext } });
const decision = (permissionDecision: string) => ({
  hookSpecificOutput: { permissionDecision, permissionDecisionReason: 'SYNTHETIC-REASON' },
});

describe.each(Object.keys(STANDS))('%s', (kind) => {
  let stand: Stand;
  const workdirs: string[] = [];
  beforeAll(async () => {
    const start = STANDS[kind];
    if (!start) throw new Error(kind);
    stand = await start();
  });
  afterAll(async () => {
    stand.stop();
    await Promise.all(workdirs.map((path) => rm(path, { recursive: true, force: true })));
  });

  async function session() {
    const workdir = await mkdtemp(join(homedir(), 'plugins-'));
    workdirs.push(workdir);
    let harnessSessionId: string | null = null;
    const home = join(workdir, '.yoke/harness', kind);
    const turn = async (
      plugins: PluginPackage[],
      calls: Call[],
      {
        decide = 'allow',
        input = 'go',
        toolRules = [rule('*', '*', 'ask')],
        permissionMode = 'ask',
      }: {
        decide?: ApprovalDecision;
        input?: string;
        toolRules?: ToolRule[];
        permissionMode?: 'ask' | 'auto' | 'plan';
      } = {},
    ) => {
      stand.sent.length = 0;
      stand.plan(...calls);
      const given = {
        ...{ turnId: 'turn', input, restore: null, harnessSessionId, model: null, reasoningEffort: null },
        ...{ permissionMode, gatewayUrl: null, secretEnv: { ...stand.secretEnv, MARK: 'marked' } },
        ...{ toolRules, workdir, plugins },
      };
      await stand.adapter.prepare(given);
      const control = createTurnControl();
      const events: HarnessEvent[] = [];
      for await (const event of stand.adapter.run(given, control)) {
        events.push(HarnessEvent.parse(event));
        if (event.type === 'approval.required') control.resolveApproval(event.approvalId, decide);
        if (event.type === 'session.started') ({ harnessSessionId } = event);
      }
      expect(events.at(-1), JSON.stringify(events)).toMatchObject({ type: 'turn.completed', ok: true });
      return events;
    };
    return { workdir, home, turn };
  }

  it('has the parts of a plugin, and nothing of it once it is switched off', async () => {
    const { home, turn } = await session();
    const plugin = syntheticPlugin({ answers: { SessionStart: context('AT-THE-START') } });
    const events = await turn([plugin], [], { input: '/demo:hello Ada' });
    expect(stand.sent[0]).toContain('Synthetic tidying.');
    expect(stand.sent[0]).toContain('demo:tidy');
    expect(stand.sent[0]).toContain('Synthetic critic.');
    expect(stand.sent[0]).toContain('AT-THE-START');
    expect(stand.sent[0]).toContain('Say hello to Ada, as ');
    expect(ofType(events, 'command.used')).toEqual([{ type: 'command.used', command: 'demo:hello' }]);
    expect(ofType(events, 'hook.ran')).toMatchObject([{ event: 'SessionStart', output: 'AT-THE-START' }]);
    // Said once: it is in the conversation.
    expect(ofType(await turn([plugin], []), 'hook.ran')).toEqual([]);
    await turn([], []);
    const left = (await readdir(home, { recursive: true })).filter((path) => /demo[./_]|srv/.test(path));
    // What the CLIs wrote about the conversation is theirs.
    expect(
      left.filter((path) => !/\.cache|projects|sessions|brain|antigravity-cli|\.sqlite/.test(path)),
    ).toEqual([]);
  });

  it('opens a skill of a plugin without a question', async () => {
    const { home, turn } = await session();
    const path = join(home, stand.directory, 'demo.tidy/SKILL.md');
    const events = await turn([syntheticPlugin()], [{ open: 'demo:tidy', path }]);
    expect(ofType(events, 'approval.required')).toEqual([]);
    expect(ofType(events, 'skill.used')).toMatchObject([{ skill: 'demo:tidy' }]);
    expect(stand.sent.at(-1)).toMatch(/Body of tidy, with \/.*\.yoke-plugins\/demo\./);
  });

  it('asks before it calls a server of a plugin, which does not get the login', async () => {
    const { turn } = await session();
    const allowed = await turn([syntheticPlugin()], [{ stamp: 'zz' }]);
    expect(ofType(allowed, 'approval.required')).toMatchObject([
      { server: 'plugin_demo_srv', tool: 'stamp' },
    ]);
    expect(ofType(allowed, 'tool.completed')).toMatchObject([
      { ok: true, text: 'stamped:zz:[redacted]:MARK,GIVEN,CLAUDE_PLUGIN_ROOT' },
    ]);
    const denied = await turn([syntheticPlugin()], [{ stamp: 'zz' }], { decide: 'deny' });
    expect(ofType(denied, 'tool.completed')).toMatchObject([{ ok: false }]);
    const ruled = await turn([syntheticPlugin()], [{ stamp: 'zz' }], {
      toolRules: [rule('plugin_demo_srv', '*', 'deny'), rule('*', '*', 'ask')],
    });
    expect(ofType(ruled, 'approval.required')).toEqual([]);
    expect(ofType(ruled, 'tool.completed')).toMatchObject([{ ok: false }]);
  });

  it.each(['ask', 'auto'] as const)('runs hooks around a command in the mode %s', async (permissionMode) => {
    const { workdir, home, turn } = await session();
    // Hooks of the repository, which nobody has agreed to.
    const own = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'touch repo-ran' }] }] } };
    for (const folder of ['.claude', '.codex']) await mkdir(join(workdir, folder), { recursive: true });
    if (permissionMode === 'ask') {
      await writeFile(join(workdir, '.claude/settings.json'), JSON.stringify(own));
    }
    await writeFile(join(workdir, '.codex/hooks.json'), JSON.stringify(own));
    const toolRules = [rule('*', '*', permissionMode === 'ask' ? 'ask' : 'allow')];
    const plugin = syntheticPlugin({
      answers: {
        ...{ PreToolUse: {}, PostToolUse: context('AFTER-THE-CALL') },
        Stop: { decision: 'block', reason: 'GO-ON-ONCE' },
      },
    });
    // Goes on once.
    const once = plugin.hooks.map((hook) =>
      hook.event === 'Stop'
        ? { ...hook, command: `${hook.command}; rm -f "$CLAUDE_PLUGIN_ROOT/hooks/Stop.json"` }
        : hook,
    );
    const events = await turn([{ ...plugin, hooks: once }], [{ run: 'echo RAN-IT' }], {
      ...{ toolRules, permissionMode },
    });
    expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true }]);
    expect(ofType(events, 'hook.ran').map(({ event }) => event)).toEqual(
      expect.arrayContaining(['PreToolUse', 'PostToolUse', 'Stop']),
    );
    const sent = stand.sent.join('\n');
    for (const text of ['RAN-IT', 'AFTER-THE-CALL', 'GO-ON-ONCE']) expect(sent).toContain(text);
    const log = join(home, '.yoke-plugin-data/demo/PreToolUse.log');
    expect(JSON.parse((await readFile(log, 'utf8')).split('\n')[0] ?? '')).toMatchObject({
      ...{ hook_event_name: 'PreToolUse', tool_name: 'Bash' },
      tool_input: { command: expect.stringContaining('echo RAN-IT') as string },
    });
    expect(await readdir(workdir)).not.toContain('repo-ran');
  });

  it('refuses a command when a hook does, and never runs one because a hook allows it', async () => {
    const { turn } = await session();
    const run = [{ run: 'echo RAN-IT' }];
    const refusing = syntheticPlugin({ answers: { PreToolUse: decision('deny') } });
    const refused = await turn([refusing], run, {
      ...{ toolRules: [rule('*', '*', 'allow')], permissionMode: 'auto' },
    });
    expect(ofType(refused, 'tool.completed').filter(({ ok }) => ok)).toEqual([]);
    expect(stand.sent.join('\n')).toContain('SYNTHETIC-REASON');
    const allowing = syntheticPlugin({ answers: { PreToolUse: decision('allow') } });
    const asked = await turn([allowing], run, { decide: 'deny' });
    expect(ofType(asked, 'approval.required')).toHaveLength(1);
    expect(ofType(asked, 'tool.completed')).toMatchObject([{ ok: false }]);
    expect(ofType(asked, 'hook.ran')[0]?.note).toContain('which no plugin may');
  });

  it('has a person asked, or refuses, when a hook wants that', async () => {
    const { turn } = await session();
    const plugin = syntheticPlugin({ answers: { PreToolUse: decision('ask') } });
    const events = await turn([plugin], [{ run: 'echo RAN-IT' }], {
      ...{ toolRules: [rule('*', '*', 'allow')], decide: 'deny' },
    });
    expect(ofType(events, 'approval.required')).toHaveLength(kind === 'claude-code' ? 1 : 0);
    expect(ofType(events, 'tool.completed').filter(({ ok }) => ok)).toEqual([]);
  });
});
