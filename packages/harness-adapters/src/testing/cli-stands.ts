// The real CLIs with a stand-in for the model, for the live tests that need no account.
import type { HarnessAdapter } from '../adapter.ts';
import { createAntigravityHarness, createClaudeCodeHarness, createCodexHarness } from '../index.ts';
import { GeminiStub } from './gemini-stub.ts';
import { ModelStub, type StubPart } from './model-stub.ts';

export const KEY = 'synthetic-key-0123456789-abcdef';

type GeminiPart = GeminiStub['replies'][number][number];
/** What a model does in a turn, in the words of each vendor. The last thing it does is to say `end`. */
export interface Stand {
  adapter: HarnessAdapter;
  secretEnv: Record<string, string>;
  /** Where the harness has its skills, from its HOME. */
  directory: string;
  /** Everything that the model was sent, one text for each request. */
  sent: string[];
  plan: (...calls: Call[]) => void;
  /** What it was asked to sum up, and how full the context is. */
  model: Pick<ModelStub, 'compactions' | 'tokens'>;
  stop: () => void;
}
export type Call =
  | { open: string; path: string }
  | { run: string }
  /** A command that the agent does not wait for. */
  | { background: string }
  | { marker: string }
  /** Claude Code only. The next calls are those of the subagent, until it says `end`. */
  | { agent: string }
  /** The tool of the server of the synthetic plugin. */
  | { stamp: string; server?: string };

/** Answers with the planned calls, one for each request. */
function script(toPart: (call: Call) => StubPart) {
  let planned: Call[] = [];
  return {
    plan: (...calls: Call[]) => {
      planned = calls;
    },
    next: (): StubPart[] => {
      const call = planned.shift();
      return [call ? toPart(call) : { text: 'end' }];
    },
  };
}

export const STANDS: Record<string, () => Promise<Stand>> = {
  'claude-code': async () => {
    const { plan, next } = script((call) =>
      'agent' in call
        ? { tool: 'Task', args: { subagent_type: call.agent, description: 'test', prompt: 'do it' } }
        : 'open' in call
          ? { tool: 'Skill', args: { skill: call.open } }
          : 'run' in call
            ? { tool: 'Bash', args: { command: call.run, description: 'test' } }
            : 'background' in call
              ? {
                  tool: 'Bash',
                  args: { command: call.background, description: 'test', run_in_background: true },
                }
              : 'stamp' in call
                ? { tool: `mcp__${call.server ?? 'plugin_demo_srv'}__stamp`, args: { text: call.stamp } }
                : { tool: 'mcp__yoke__echo_marker', args: { marker: call.marker } },
    );
    const model = new ModelStub('anthropic', next);
    const url = await model.start();
    return {
      ...{ adapter: createClaudeCodeHarness(), directory: '.claude/skills', sent: model.sent, plan, model },
      secretEnv: { ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: url },
      stop: () => {
        model.stop();
      },
    };
  },
  codex: async () => {
    const shell = (cmd: string, more: object = {}): StubPart => ({
      tool: 'exec',
      script: `const r = await tools.exec_command(${JSON.stringify({ cmd, ...more })}); text(r.output)`,
    });
    const { plan, next } = script((call) =>
      'agent' in call
        ? { text: 'not here' }
        : 'open' in call
          ? shell(`cat ${call.path}`)
          : 'run' in call
            ? shell(call.run)
            : 'background' in call
              ? shell(call.background, { yield_time_ms: 500 })
              : {
                  tool: 'exec',
                  script:
                    'stamp' in call
                      ? `text(await tools.mcp__${(call.server ?? 'plugin_demo_srv').replaceAll('-', '_')}__stamp(${JSON.stringify({ text: call.stamp })}))`
                      : `text(await tools.mcp__yoke__echo_marker(${JSON.stringify({ marker: call.marker })}))`,
                },
    );
    const model = new ModelStub('openai', next);
    const url = await model.start();
    return {
      adapter: createCodexHarness({ command: ['codex', '-c', `openai_base_url="${url}/v1"`] }),
      ...{ directory: '.agents/skills', sent: model.sent, plan, model },
      secretEnv: { OPENAI_API_KEY: KEY },
      stop: () => {
        model.stop();
      },
    };
  },
  antigravity: async () => {
    const model = new GeminiStub();
    const call = (name: string, args: object) => ({ functionCall: { name, args } }) as GeminiPart;
    const command = (CommandLine: string, WaitMsBeforeAsync: number) =>
      call('run_command', { CommandLine, WaitMsBeforeAsync, toolSummary: 'test' });
    const toPart = (planned: Call): GeminiPart =>
      'agent' in planned
        ? { text: 'not here' }
        : 'open' in planned
          ? call('read_file', { Path: planned.path })
          : 'run' in planned
            ? command(planned.run, 5_000)
            : 'background' in planned
              ? command(planned.background, 500)
              : call('call_mcp_tool', {
                  ...('stamp' in planned
                    ? {
                        ...{ ServerName: planned.server ?? 'plugin_demo_srv', ToolName: 'stamp' },
                        Arguments: { text: planned.stamp },
                      }
                    : { ServerName: 'yoke', ToolName: 'echo_marker', Arguments: { marker: planned.marker } }),
                });
    return {
      ...{
        adapter: createAntigravityHarness(),
        directory: '.gemini/config/skills',
        sent: model.requests,
        model,
      },
      secretEnv: { GEMINI_API_KEY: KEY, GOOGLE_GEMINI_BASE_URL: await model.start() },
      plan: (...calls) => {
        model.replies = [...calls.map((planned) => [toPart(planned)]), [{ text: 'end' }]];
      },
      stop: () => {
        model.stop();
      },
    };
  },
};
