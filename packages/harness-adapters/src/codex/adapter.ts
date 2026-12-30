import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { HarnessAdapter, TurnContext } from '../adapter.ts';
import { harnessHome, removeHomeFiles, writeHomeFiles } from '../cli/home.ts';
import { filesShown, onlyReads, unwrapShell } from '../cli/reading.ts';
import { type SkillFormat, writeSkills } from '../cli/skills.ts';
import type { ToolCall } from '../cli/turn-output.ts';
import { parseObject } from '../cli/json-lines.ts';
import { fileLogin, missingLogin, without } from '../cli/login.ts';
import type { CliHarnessOptions } from '../cli/options.ts';
import type { LoginIdentifiers } from '../cli/redaction.ts';
import { runCliTurn, turnText, type Login } from '../cli/run-turn.ts';
import { CONNECTOR_CALL_LIMIT_SECONDS } from '../cli/timeouts.ts';
import { cliVersion } from '../cli/version.ts';
import { runsUnattended, toolEffect } from '../tool-rules.ts';
import { readCodexLimits } from './live-limits.ts';
import { CODEX_MODELS } from './models.ts';
import { connectCodex } from './protocol.ts';

const KIND = 'codex';
const NAME = { label: 'Codex', binary: 'codex' };
/** The content of `auth.json` as `codex login` writes it. */
const AUTH_JSON = 'YOKE_CODEX_AUTH_JSON';
const API_KEY = 'OPENAI_API_KEY';
const CONFIG_FILE = '.codex/config.toml';
const AUTH_FILE = '.codex/auth.json';
const INSTRUCTIONS = 'AGENTS.md';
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
    }),
    models: () => CODEX_MODELS,
    version: () => cliVersion(NAME, options),
    readLimits: readCodexLimits,
    prepare,
    run: (turn, control) =>
      runCliTurn(
        turn,
        control,
        options,
        { kind: KIND, configFile: CONFIG_FILE, identifiers: CODEX_IDENTIFIERS, reads, skills: SKILLS },
        () => ({
          name: NAME,
          args: ['app-server'],
          login: login(turn.secretEnv),
          connect: (io) =>
            connectCodex(io, {
              text: turnText(turn),
              images: (turn.images ?? []).map(({ path }) => path),
              cwd: turn.workdir,
              threadId: turn.harnessSessionId,
              model: turn.model,
              effort: turn.reasoningEffort,
              planning: turn.permissionMode === 'plan',
              unattended: runsUnattended(turn),
              subscribed: Boolean(turn.secretEnv[AUTH_JSON]),
            }),
        }),
      ),
  };
}

async function prepare(turn: TurnContext): Promise<void> {
  await writeSkills(turn, SKILLS);
  const home = harnessHome(turn, KIND);
  // The configuration of a repository can allow commands, so it counts only where nothing asks anyway.
  const trusted = runsUnattended(turn);
  // Codex then skips the instructions of the repository too. As the user's own they are read.
  const instructions = trusted
    ? undefined
    : await readFile(join(turn.workdir, INSTRUCTIONS), 'utf8').catch(() => undefined);
  await removeHomeFiles(home, [{ path: HOME_INSTRUCTIONS }]);
  const directory = await realpath(turn.workdir).catch(() => turn.workdir);
  const content = trusted
    ? config(turn)
    : `${config(turn)}[projects.${JSON.stringify(directory)}]\ntrust_level = "untrusted"\n`;
  await writeHomeFiles(home, [
    { path: CONFIG_FILE, content },
    ...(instructions === undefined ? [] : [{ path: HOME_INSTRUCTIONS, content: instructions }]),
  ]);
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
  const env = without(secretEnv, [AUTH_JSON, API_KEY]);
  const authJson = secretEnv[AUTH_JSON];
  if (authJson) {
    if (!parseObject(authJson)) throw new Error(`${AUTH_JSON} is not a JSON object`);
    return fileLogin(env, { [AUTH_FILE]: authJson });
  }
  const apiKey = secretEnv[API_KEY];
  if (!apiKey) return missingLogin(NAME, [AUTH_JSON, API_KEY]);
  // The app server does not read the variable, only this file.
  return fileLogin(env, { [AUTH_FILE]: JSON.stringify({ [API_KEY]: apiKey }) });
}

/** Strings are written as JSON, which is also valid TOML. */
function config({ gatewayUrl, toolRules }: TurnContext): string {
  const allowed = (tool: string) => toolEffect(toolRules, KIND, tool) === 'allow';
  return [
    'cli_auth_credentials_store = "file"',
    // Runs without asking, so anything short of `allow` has to turn it off.
    `web_search = ${JSON.stringify(allowed('web_search') ? 'live' : 'disabled')}`,
    '[features]',
    // Otherwise the agent only sees the names of skills, and cannot tell when to use one.
    'omit_skill_descriptions = false',
    // Connectors and plugins of the user's ChatGPT account would bypass the gateway.
    'apps = false',
    'plugins = false',
    'remote_plugin = false',
    // Hooks of a repository would run commands without asking.
    'hooks = false',
    // Writes the environment, and with it the turn's secrets, to a file.
    'shell_snapshot = false',
    ...(gatewayUrl === null
      ? []
      : [
          '[mcp_servers.yoke]',
          `url = ${JSON.stringify(gatewayUrl)}`,
          'default_tools_approval_mode = "prompt"',
          `tool_timeout_sec = ${String(CONNECTOR_CALL_LIMIT_SECONDS)}`,
        ]),
    '',
  ].join('\n');
}
