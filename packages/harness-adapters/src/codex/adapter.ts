import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stringify } from 'smol-toml';
import type { HarnessAdapter, TurnContext } from '../adapter.ts';
import { harnessHome, removeHomeFiles, writeHomeFiles } from '../cli/home.ts';
import { filesShown, onlyReads, unwrapShell } from '../cli/reading.ts';
import { writeRelay } from '../cli/hook-relay.ts';
import { directoriesOf, reportServers } from '../cli/machine-servers.ts';
import { writePlugins, writeServers } from '../cli/plugins.ts';
import { type SkillFormat, writeSkills } from '../cli/skills.ts';
import type { ToolCall } from '../cli/turn-output.ts';
import { parseObject } from '../cli/json-lines.ts';
import { fileLogin, missingLogin, without } from '../cli/login.ts';
import type { CliHarnessOptions } from '../cli/options.ts';
import type { LoginIdentifiers } from '../cli/redaction.ts';
import { runCliTurn, type Login } from '../cli/run-turn.ts';
import { CONNECTOR_CALL_LIMIT_SECONDS } from '../cli/timeouts.ts';
import { cliVersion } from '../cli/version.ts';
import { toolEffect } from '../tool-rules.ts';
import { readCodexLimits } from './live-limits.ts';
import { CODEX_MODELS } from './models.ts';
import { deliver, giveBack, lend } from './connectors.ts';
import { ownServers, planned, planTurn, type UsedServers } from './own-servers.ts';
import {
  codexEvents,
  HOOK_EVENTS,
  hooksConfig,
  pluginServerConfig,
  relayCodexHook,
  writeCodexAgents,
} from './plugins.ts';
import { connectCodex } from './protocol.ts';
import { secretsOf } from './server-entry.ts';
import { codexServerSignIns } from './server-sign-ins.ts';

const KIND = 'codex';
const NAME = { label: 'Codex', binary: 'codex' };
/** The content of `auth.json` as `codex login` writes it. */
const AUTH_JSON = 'YOKE_CODEX_AUTH_JSON';
const API_KEY = 'OPENAI_API_KEY';
const LOGIN_VARIABLES = [AUTH_JSON, API_KEY];
const CONFIG_FILE = '.codex/config.toml';
const AUTH_FILE = '.codex/auth.json';
const INSTRUCTIONS = ['AGENTS.override.md', 'AGENTS.md'];
const HOME_INSTRUCTIONS = '.codex/AGENTS.md';
/** Codex writes the account ID into its session files, as the creator of the thread. */
export const CODEX_IDENTIFIERS: LoginIdentifiers = { [AUTH_JSON]: ['tokens.account_id'] };

export function createCodexHarness(options: CliHarnessOptions = {}): HarnessAdapter {
  return {
    kind: KIND,
    capabilities: () => ({
      liveApproval: true,
      interrupt: true,
      resume: true,
      authModes: ['api_key', 'subscription_stored'],
      permissionModes: ['plan', 'ask', 'auto'],
      images: true,
      background: { messages: true, keepsBackground: true },
      // It decides itself what stays.
      compaction: { manual: true, instructions: false },
      plugins: { agents: true, hookEvents: [...HOOK_EVENTS] },
    }),
    models: () => CODEX_MODELS,
    version: () => cliVersion(NAME, options),
    readLimits: readCodexLimits,
    prepare,
    ownServers: ownServers(options),
    serverSignIns: codexServerSignIns,
    run: (turn, control) =>
      runCliTurn(
        turn,
        control,
        options,
        {
          ...{ kind: KIND, configFile: CONFIG_FILE, identifiers: CODEX_IDENTIFIERS, reads, skills: SKILLS },
          ...{ loginVariables: LOGIN_VARIABLES, relayHook: relayCodexHook },
          cleanUp: () => giveBack(turn),
          secretsOf,
        },
        async ({ text, compact }) => {
          const servers = await planned(turn);
          return {
            name: NAME,
            args: ['app-server'],
            login: login(turn.secretEnv),
            connect: (io) =>
              connectCodex(io, {
                text,
                compact,
                images: (turn.images ?? []).map(({ path }) => path),
                cwd: turn.workdir,
                hooksIn: codexEvents(turn).length > 0 ? harnessHome(turn, KIND) : null,
                threadId: turn.harnessSessionId,
                choice: turn,
                subscribed: Boolean(turn.secretEnv[AUTH_JSON]),
                servers: {
                  servers,
                  connectors: {
                    connectors: turn.connectors ?? [],
                    renew: turn.renewConnector,
                    write: (now) => deliver(turn, now),
                  },
                  report: async (now) => {
                    if (!turn.servers) return;
                    await reportServers(harnessHome(turn, KIND), now, (all) => {
                      io.output.servers(all);
                    });
                  },
                },
              }),
          };
        },
      ),
  };
}

async function prepare(turn: TurnContext): Promise<void> {
  const home = harnessHome(turn, KIND);
  await writePlugins(turn, KIND);
  await writeSkills(turn, SKILLS);
  await writeCodexAgents(turn);
  await writeServers(turn, { kind: KIND, login: LOGIN_VARIABLES });
  if (codexEvents(turn).length > 0) await writeRelay(home);
  // A turn before this one may have had no end.
  await giveBack(turn);
  const own = await planTurn(turn);
  await lend(turn, Object.keys(own), turn.connectors ?? []);
  // The configuration of a repository can start servers, allow commands and set variables, in no mode with a
  // question. So no repository is trusted, and nothing in its `.codex` counts.
  const directories = await directoriesOf(turn.workdir);
  const untrusted = [...new Set([...directories, turn.workdir])].map(
    (directory) => `[projects.${JSON.stringify(directory)}]\ntrust_level = "untrusted"\n`,
  );
  const content = [config(turn, own), ...untrusted].join('');
  // Codex then skips the instructions of the repository too. As the user's own they are read.
  const instructions = await instructionsIn(directories);
  await removeHomeFiles(home, [{ path: HOME_INSTRUCTIONS }]);
  await writeHomeFiles(home, [
    { path: CONFIG_FILE, content },
    ...(instructions === undefined ? [] : [{ path: HOME_INSTRUCTIONS, content: instructions }]),
  ]);
}

/** As Codex collects them: from the top of the repository down, and one file of each directory. */
async function instructionsIn(directories: readonly string[]): Promise<string | undefined> {
  const texts = await Promise.all(
    [...directories].reverse().map(async (directory) => {
      for (const name of INSTRUCTIONS) {
        const text = await readFile(join(directory, name), 'utf8').catch(() => '');
        if (text.trim() !== '') return [text];
      }
      return [];
    }),
  );
  return texts.flat().length > 0 ? texts.flat().join('\n\n') : undefined;
}

/** What a call runs in the shell, when it is one that can be understood. */
function commandOf({ tool, args }: ToolCall): string | undefined {
  if (tool !== 'shell' || typeof args !== 'object' || args === null || !('command' in args)) return undefined;
  return typeof args.command === 'string' ? unwrapShell(args.command) : undefined;
}

/** Codex has a plan mode, but it only instructs the model. What it asks about is decided here. */
function reads(call: ToolCall): boolean {
  const line = commandOf(call);
  return line !== undefined && onlyReads(line);
}

/** Codex has no tool for skills: it reads their files with the shell. */
const SKILLS: SkillFormat = {
  kind: KIND,
  directory: '.agents/skills',
  reads: (call) => filesShown(commandOf(call) ?? ''),
};

function login(secretEnv: Readonly<Record<string, string>>): Login {
  const env = without(secretEnv, LOGIN_VARIABLES);
  const authJson = secretEnv[AUTH_JSON];
  if (authJson) {
    if (!parseObject(authJson)) throw new Error(`${AUTH_JSON} is not a JSON object`);
    return fileLogin(env, { [AUTH_FILE]: authJson });
  }
  const apiKey = secretEnv[API_KEY];
  if (!apiKey) return missingLogin(NAME, LOGIN_VARIABLES);
  // The app server does not read the variable, only this file.
  return fileLogin(env, { [AUTH_FILE]: JSON.stringify({ [API_KEY]: apiKey }) });
}

/** Strings are written as JSON, which is also valid TOML. */
function config(turn: TurnContext, own: UsedServers): string {
  const { toolRules } = turn;
  const allowed = (tool: string) => toolEffect(toolRules, KIND, tool) === 'allow';
  return [
    'cli_auth_credentials_store = "file"',
    'mcp_oauth_credentials_store = "file"',
    // Runs without asking, so anything short of `allow` has to turn it off.
    `web_search = ${JSON.stringify(allowed('web_search') ? 'live' : 'disabled')}`,
    '[features]',
    // Otherwise the agent only sees the names of skills, and cannot tell when to use one.
    'omit_skill_descriptions = false',
    // Connectors and plugins of the user's ChatGPT account would bypass the gateway.
    'apps = false',
    'plugins = false',
    'remote_plugin = false',
    // Those of a repository would run commands without asking. Codex runs only what was trusted, which are the
    // ones that ask the platform.
    `hooks = ${String(codexEvents(turn).length > 0)}`,
    // Writes the environment, and with it the turn's secrets, to a file.
    'shell_snapshot = false',
    ...hooksConfig(turn, harnessHome(turn, KIND)),
    stringify({ mcp_servers: servers(turn, own) }),
    '',
  ].join('\n');
}

/** All of them ask before each call. Those of the platform win over others with the same name. */
function servers(turn: TurnContext, own: UsedServers): Record<string, object> {
  const { gatewayUrl, connectors = [] } = turn;
  const all: Record<string, object> = {
    ...own,
    ...pluginServerConfig(turn),
    ...Object.fromEntries(connectors.map(({ name, url }) => [name, { url }])),
    ...(gatewayUrl !== null && { yoke: { url: gatewayUrl } }),
  };
  const common = { tool_timeout_sec: CONNECTOR_CALL_LIMIT_SECONDS };
  return Object.fromEntries(
    Object.entries(all).map(([name, server]) => [
      name,
      { ...common, ...server, default_tools_approval_mode: 'prompt' },
    ]),
  );
}
