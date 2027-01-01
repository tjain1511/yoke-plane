import { readFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import type { HarnessAdapter, TurnContext, TurnInput } from '../adapter.ts';
import { harnessHome, writeHomeFiles } from '../cli/home.ts';
import { filesShown, onlyReads } from '../cli/reading.ts';
import { nativeEvents, pluginServers, writePlugins, writeServers } from '../cli/plugins.ts';
import { type SkillFormat, writeSkills } from '../cli/skills.ts';
import type { ToolCall } from '../cli/turn-output.ts';
import { runsUnattended } from '../tool-rules.ts';
import { fileLogin, missingLogin } from '../cli/login.ts';
import type { CliHarnessOptions } from '../cli/options.ts';
import { runCliTurn } from '../cli/run-turn.ts';
import { CONNECTOR_CALL_LIMIT_SECONDS } from '../cli/timeouts.ts';
import { cliVersion } from '../cli/version.ts';
import { CLAUDE_CODE_MODELS } from './models.ts';
import { HOOK_EVENTS, NATIVE_PLUGINS, writeNativePlugins } from './plugins.ts';
import { connectClaudeCode, QUESTIONS, type UserContent } from './protocol.ts';

const KIND = 'claude-code';
const NAME = { label: 'Claude Code', binary: 'claude' };
const LOGIN_VARIABLES = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'];
const MCP_CONFIG = 'yoke-mcp.json';

/** Built-in tools that touch the machine or the network. */
const GOVERNED_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch'];
/** Built-in tools that only organise work or ask people; what they lead to is governed. */
const HELPER_TOOLS = ['Task', 'TaskStop', 'Skill', 'ToolSearch', QUESTIONS];

/** Leaves every decision to the platform, whatever the settings of a repository say. */
const askAboutAll = (turn: TurnContext) => ({
  // `ask` beats every `allow`.
  permissions: {
    ask: [...GOVERNED_TOOLS, 'mcp__yoke', ...pluginServers(turn, KIND).map(({ key }) => `mcp__${key}`)],
  },
  // Hooks run commands without asking.
  disableAllHooks: true,
  // A skill can have commands in its text that run when it is opened. Those of a repository too.
  disableSkillShellExecution: true,
});

/** How a turn is told what it may do. Nothing asks in `bypassPermissions`, except where a repository says so. */
function permissionArgs(turn: TurnInput): string[] {
  const settings = (mode: string, value: object) => [
    ...['--permission-mode', mode, '--settings', JSON.stringify(value)],
  ];
  if (turn.permissionMode === 'plan') {
    return settings('plan', {
      ...askAboutAll(turn),
      // A model would decide what is safe while planning.
      useAutoModeDuringPlan: false,
    });
  }
  // Claude Code refuses to start in this mode as root. It then asks, and the rules allow.
  if (runsUnattended(turn) && process.getuid?.() !== 0) return settings('bypassPermissions', {});
  return settings('manual', askAboutAll(turn));
}

const textOf = (args: unknown, name: string): string => {
  const value: unknown = typeof args === 'object' && args !== null ? Reflect.get(args, name) : undefined;
  return typeof value === 'string' ? value : '';
};

/** In the plan mode the agent writes its plan with its tools for files, into the CLI's own directory. */
const savesPlan =
  (turn: TurnContext) =>
  ({ tool, args }: Pick<ToolCall, 'tool' | 'args'>): boolean => {
    if (turn.permissionMode !== 'plan' || !['Write', 'Edit'].includes(tool)) return false;
    const plans = join(harnessHome(turn, KIND), '.claude', 'plans');
    return dirname(normalize(textOf(args, 'file_path'))) === plans;
  };

/**
 * Claude Code replaces parts of the text of a skill: commands in it by what they print, and arguments. Ours
 * is the same text for every harness, so it is written to come out as it is.
 */
const plainText = (text: string): string =>
  text
    .replace(/!(?=`)/g, '! ')
    .replace(/```!/g, '``` !')
    .replace(/\$(?=ARGUMENTS\b|\d)/g, '\\$');

const SKILLS: SkillFormat = {
  kind: KIND,
  directory: '.claude/skills',
  ofPlugin: (plugin) => `${NATIVE_PLUGINS}/${plugin}/skills`,
  instructions: plainText,
  named: ({ tool, args }) => (tool === 'Skill' ? textOf(args, 'skill').replace(/^\//, '') : undefined),
  reads: ({ tool, args }) =>
    tool === 'Read'
      ? [textOf(args, 'file_path')]
      : tool === 'Bash'
        ? filesShown(textOf(args, 'command'))
        : undefined,
};

/** Built-in tools that change nothing in the project. */
const reads =
  (turn: TurnContext) =>
  (call: ToolCall): boolean => {
    if (['Read', 'WebFetch', 'WebSearch', ...HELPER_TOOLS].includes(call.tool)) return true;
    return call.tool === 'Bash' ? onlyReads(textOf(call.args, 'command')) : savesPlan(turn)(call);
  };

const mcpConfig = (turn: TurnContext): string => {
  const { gatewayUrl } = turn;
  const servers = pluginServers(turn, KIND).map(
    ({ key, ...start }) => [key, { type: 'stdio', ...start }] as const,
  );
  return JSON.stringify({
    mcpServers: {
      ...Object.fromEntries(servers),
      ...(gatewayUrl !== null && { yoke: { type: 'http', url: gatewayUrl } }),
    },
  });
};

export function createClaudeCodeHarness(options: CliHarnessOptions = {}): HarnessAdapter {
  return {
    kind: KIND,
    capabilities: () => ({
      liveApproval: true,
      interrupt: true,
      resume: true,
      authModes: ['api_key', 'subscription_stored'],
      permissionModes: ['plan', 'ask', 'auto'],
      images: true,
      plugins: { agents: true, hookEvents: [...HOOK_EVENTS] },
      background: { messages: true, keepsBackground: true },
    }),
    models: () => CLAUDE_CODE_MODELS,
    version: () => cliVersion(NAME, options),
    prepare: async (turn: TurnContext) => {
      await writePlugins(turn, KIND);
      await writeNativePlugins(turn, KIND);
      await writeSkills(turn, SKILLS);
      await writeServers(turn, { kind: KIND, login: LOGIN_VARIABLES });
      await writeHomeFiles(harnessHome(turn, KIND), [{ path: MCP_CONFIG, content: mcpConfig(turn) }]);
    },
    run: (turn, control) =>
      runCliTurn(
        turn,
        control,
        options,
        {
          ...{ kind: KIND, configFile: MCP_CONFIG, reads: reads(turn), skills: SKILLS },
          loginVariables: LOGIN_VARIABLES,
        },
        async ({ text, hooks }) => {
          if (!LOGIN_VARIABLES.some((name) => turn.secretEnv[name])) missingLogin(NAME, LOGIN_VARIABLES);
          const content = await contentOf(turn, text);
          return {
            name: NAME,
            args: args(turn),
            login: fileLogin(
              { ...turn.secretEnv, MCP_TOOL_TIMEOUT: String(CONNECTOR_CALL_LIMIT_SECONDS * 1000) },
              {},
            ),
            connect: (io) =>
              connectClaudeCode(io, content, savesPlan(turn), { hooks, events: nativeEvents(turn) }),
          };
        },
      ),
  };
}

/** Images go in front of the text, where the vendor advises to have them. The API takes no empty text. */
async function contentOf({ images = [] }: TurnInput, text: string): Promise<UserContent> {
  if (images.length === 0) return text;
  const blocks = await Promise.all(
    images.map(async ({ path, mediaType }) => ({
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: mediaType, data: await readFile(path, 'base64') },
    })),
  );
  return [...blocks, ...(text === '' ? [] : [{ type: 'text' as const, text }])];
}

const args = (turn: TurnInput): string[] => {
  const { harnessSessionId, model, reasoningEffort } = turn;
  return [
    '-p',
    ...['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
    '--include-partial-messages',
    ...['--permission-prompt-tool', 'stdio', ...permissionArgs(turn)],
    // Leaves out tools that act on the user's cloud account or need a process that outlives the turn.
    ...['--tools', [...GOVERNED_TOOLS, ...HELPER_TOOLS].join(',')],
    ...['--mcp-config', join(harnessHome(turn, KIND), MCP_CONFIG), '--strict-mcp-config'],
    ...(turn.plugins ?? []).flatMap(({ name }) => [
      '--plugin-dir',
      join(harnessHome(turn, KIND), NATIVE_PLUGINS, name),
    ]),
    // Always given: a resumed session would go on with the model of its last turn, but not its effort.
    ...['--model', model ?? 'default'],
    ...(reasoningEffort === null ? [] : ['--effort', reasoningEffort]),
    ...(harnessSessionId === null ? [] : ['--resume', harnessSessionId]),
  ];
};
