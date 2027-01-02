import { dirname, join, normalize } from 'node:path';
import type { AgentChoice, PermissionMode } from '@yoke/contracts';
import type { HarnessAdapter, TurnContext, TurnInput } from '../adapter.ts';
import { harnessHome, writeHomeFiles } from '../cli/home.ts';
import { filesShown, onlyReads } from '../cli/reading.ts';
import { isRemote, reportServers, type ServerPlan } from '../cli/machine-servers.ts';
import { nativeEvents, pluginServers, startServer, writePlugins, writeServers } from '../cli/plugins.ts';
import { type SkillFormat, writeSkills } from '../cli/skills.ts';
import type { JsonObject } from '../cli/json-lines.ts';
import type { ToolCall } from '../cli/turn-output.ts';
import { runsUnattended } from '../tool-rules.ts';
import { fileLogin, missingLogin } from '../cli/login.ts';
import type { CliHarnessOptions } from '../cli/options.ts';
import { runCliTurn } from '../cli/run-turn.ts';
import { CONNECTOR_CALL_LIMIT_SECONDS } from '../cli/timeouts.ts';
import { asideNote, bringBack, setAside } from '../cli/set-aside.ts';
import { cliVersion } from '../cli/version.ts';
import { CLAUDE_CODE_MODELS } from './models.ts';
import { adoptOldConfig, configEnv, ownServers, planned, planTurn, withoutVariables } from './own-servers.ts';
import { deliver } from './connectors.ts';
import { HOOK_EVENTS, NATIVE_PLUGINS, writeNativePlugins } from './plugins.ts';
import { connectClaudeCode, contentOf, QUESTIONS } from './protocol.ts';
import { type RepositorySettings, SETTINGS_FILES } from './repository-settings.ts';
import { secretsOf } from './server-entry.ts';
import { claudeCodeServerSignIns } from './server-sign-ins.ts';

const KIND = 'claude-code';
const NAME = { label: 'Claude Code', binary: 'claude' };
const LOGIN_VARIABLES = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'];
const MCP_CONFIG = 'yoke-mcp.json';

/** Built-in tools that touch the machine or the network. */
const GOVERNED_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch'];
/** Built-in tools that only organise work or ask people; what they lead to is governed. */
const HELPER_TOOLS = ['Task', 'TaskStop', 'Skill', 'ToolSearch', QUESTIONS];

/** What a turn was given beside its own: servers of the harness, and settings of the repository. */
interface Given {
  own: readonly string[];
  repository: RepositorySettings;
  /** What the agent has to know of them. Not in the message, which can be a command. */
  note: string[];
}

/** In every mode. Neither asks anybody, and a repository can bring both. */
const NOTHING_RUNS = {
  // Those of agents and skills too. The hooks of plugins are not among them: the platform runs those.
  disableAllHooks: true,
  // A skill can have commands in its text that run when it is opened.
  disableSkillShellExecution: true,
};

/** Leaves every decision to the platform, whatever the settings of a repository say. */
const askAboutAll = (turn: TurnContext, { own, repository }: Given) => ({
  ...repository,
  // `ask` beats every `allow`.
  permissions: {
    ...repository.permissions,
    ask: [
      ...(repository.permissions?.ask ?? []),
      ...GOVERNED_TOOLS,
      'mcp__yoke',
      ...[...pluginServers(turn, KIND).map(({ key }) => key), ...own].map((server) => `mcp__${server}`),
    ],
  },
  ...NOTHING_RUNS,
});

/** For a mode in which the platform decides about everything. */
const asking = (
  turn: TurnContext,
  permissionMode: PermissionMode,
  given: Given,
): { mode: string; settings: JsonObject } =>
  permissionMode === 'plan'
    ? // Without it a model would decide what is safe while planning.
      { mode: 'plan', settings: { ...askAboutAll(turn, given), useAutoModeDuringPlan: false } }
    : { mode: 'manual', settings: askAboutAll(turn, given) };

/** How a turn is told what it may do. Nothing asks in `bypassPermissions`, except where a repository says so. */
function permissionArgs(turn: TurnInput, given: Given): string[] {
  // Claude Code refuses to start in this mode as root. It then asks, and the rules allow.
  const { mode, settings } =
    runsUnattended(turn) && process.getuid?.() !== 0
      ? { mode: 'bypassPermissions', settings: { ...given.repository, ...NOTHING_RUNS } }
      : asking(turn, turn.permissionMode, given);
  return ['--permission-mode', mode, '--settings', JSON.stringify(settings)];
}

/** What tells a process that runs to go on with another choice. The next step is the first to have it. */
const change =
  (turn: TurnContext, given: Given) =>
  ({ model, reasoningEffort, permissionMode }: AgentChoice): JsonObject[] => {
    // Never back to `bypassPermissions`: where nothing is held back, the rules answer with the same.
    const { mode, settings } = asking(turn, permissionMode, given);
    return [
      { subtype: 'set_model', model: model ?? 'default' },
      { subtype: 'apply_flag_settings', settings: { ...settings, effortLevel: reasoningEffort } },
      { subtype: 'set_permission_mode', mode },
    ];
  };

const textOf = (args: unknown, name: string): string => {
  const value: unknown = typeof args === 'object' && args !== null ? Reflect.get(args, name) : undefined;
  return typeof value === 'string' ? value : '';
};

/** In the plan mode the agent writes its plan with its tools for files, into the CLI's own directory. */
const savesPlan =
  (turn: TurnContext) =>
  ({ tool, args }: Pick<ToolCall, 'tool' | 'args'>): boolean => {
    if (!['Write', 'Edit'].includes(tool)) return false;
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
  reads: ({ server, tool, args }) =>
    // An MCP server may call its tools the same.
    server !== KIND
      ? undefined
      : tool === 'Read'
        ? [textOf(args, 'file_path')]
        : tool === 'Bash'
          ? filesShown(textOf(args, 'command'))
          : undefined,
};

/** Built-in tools that change nothing in the project. */
const reads =
  (turn: TurnContext) =>
  (call: ToolCall): boolean => {
    if (call.server !== KIND) return false;
    if (['Read', 'WebFetch', 'WebSearch', ...HELPER_TOOLS].includes(call.tool)) return true;
    return call.tool === 'Bash' ? onlyReads(textOf(call.args, 'command')) : savesPlan(turn)(call);
  };

const mcpConfig = (turn: TurnContext, { used }: Pick<ServerPlan, 'used'>): string => {
  const { gatewayUrl, connectors = [] } = turn;
  const servers = pluginServers(turn, KIND).map(
    ({ key, ...start }) => [key, { type: 'stdio', ...start }] as const,
  );
  const own = used.map(({ name, definition }) => {
    if (isRemote(definition)) return [name, withoutVariables(definition, LOGIN_VARIABLES)] as const;
    const { command, args: words } = startServer(turn, KIND, name);
    return [name, { type: 'stdio', command, args: words }] as const;
  });
  return JSON.stringify({
    mcpServers: {
      ...Object.fromEntries<unknown>(own),
      ...Object.fromEntries<unknown>(servers),
      ...Object.fromEntries<unknown>(connectors.map(({ name, url }) => [name, { type: 'http', url }])),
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
      compaction: { manual: true, instructions: true },
    }),
    models: () => CLAUDE_CODE_MODELS,
    version: () => cliVersion(NAME, options),
    prepare: async (turn: TurnContext) => {
      await writePlugins(turn, KIND);
      await writeNativePlugins(turn, KIND);
      await writeSkills(turn, SKILLS);
      const home = harnessHome(turn, KIND);
      await adoptOldConfig(home);
      // A turn before this one may have had no end.
      await bringBack(turn, KIND);
      const plan = await planTurn(turn);
      const others = plan.used.flatMap(({ name, definition }) =>
        isRemote(definition) ? [] : [{ name, ...definition }],
      );
      await writeServers(turn, { kind: KIND, login: LOGIN_VARIABLES, others });
      await deliver(turn, turn.connectors ?? []);
      await writeHomeFiles(home, [{ path: MCP_CONFIG, content: mcpConfig(turn, plan) }]);
    },
    ownServers: ownServers(options),
    serverSignIns: claudeCodeServerSignIns,
    run: (turn, control) =>
      runCliTurn(
        turn,
        control,
        options,
        {
          ...{ kind: KIND, configFile: MCP_CONFIG, reads: reads(turn), skills: SKILLS },
          loginVariables: LOGIN_VARIABLES,
          // Nobody needs them between two turns.
          cleanUp: async () => {
            await deliver(turn, []);
            await bringBack(turn, KIND);
          },
          secretsOf,
          compactsAsTold: true,
        },
        async ({ text, compact, hooks }) => {
          if (!LOGIN_VARIABLES.some((name) => turn.secretEnv[name])) missingLogin(NAME, LOGIN_VARIABLES);
          const servers = await planned(turn);
          const { connectors = [] } = turn;
          const own = [
            ...servers.filter(({ state }) => state === 'new').map(({ name }) => name),
            ...connectors.map(({ name }) => name),
          ];
          // The last thing before the CLI starts.
          const { paths, known } = await setAside(turn, SETTINGS_FILES);
          const given = { own, repository: known, note: asideNote(paths) };
          const content = await contentOf(turn.images, text);
          return {
            name: NAME,
            args: args(turn, given),
            login: fileLogin(
              {
                ...turn.secretEnv,
                ...configEnv(turn),
                MCP_TOOL_TIMEOUT: String(CONNECTOR_CALL_LIMIT_SECONDS * 1000),
              },
              {},
            ),
            connect: (io) =>
              connectClaudeCode(io, content, {
                compact,
                ...{ hooks, events: nativeEvents(turn), permissionMode: turn.permissionMode },
                ...{ savesPlan: savesPlan(turn), change: change(turn, given) },
                servers,
                connectors: {
                  connectors,
                  renew: turn.renewConnector,
                  write: (now) => deliver(turn, now),
                },
                report: async (now) => {
                  if (!turn.servers) return;
                  await reportServers(harnessHome(turn, KIND), now, (all) => {
                    io.output.servers(all);
                  });
                },
              }),
          };
        },
      ),
  };
}

const args = (turn: TurnInput, given: Given): string[] => {
  const { harnessSessionId, model, reasoningEffort } = turn;
  return [
    '-p',
    ...['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
    '--include-partial-messages',
    ...['--permission-prompt-tool', 'stdio', ...permissionArgs(turn, given)],
    // Leaves out tools that act on the user's cloud account or need a process that outlives the turn.
    ...['--tools', [...GOVERNED_TOOLS, ...HELPER_TOOLS].join(',')],
    ...['--mcp-config', join(harnessHome(turn, KIND), MCP_CONFIG), '--strict-mcp-config'],
    ...(turn.plugins ?? []).flatMap(({ name }) => [
      '--plugin-dir',
      join(harnessHome(turn, KIND), NATIVE_PLUGINS, name),
    ]),
    ...given.note.flatMap((note) => ['--append-system-prompt', note]),
    // Always given: a resumed session would go on with the model of its last turn, but not its effort.
    ...['--model', model ?? 'default'],
    ...(reasoningEffort === null ? [] : ['--effort', reasoningEffort]),
    ...(harnessSessionId === null ? [] : ['--resume', harnessSessionId]),
  ];
};
