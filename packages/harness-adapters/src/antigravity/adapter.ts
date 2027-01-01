import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HarnessAdapter, TurnContext } from '../adapter.ts';
import { harnessHome, writeHomeFiles } from '../cli/home.ts';
import { parseObject } from '../cli/json-lines.ts';
import { fileLogin, missingLogin, without } from '../cli/login.ts';
import type { CliHarnessOptions } from '../cli/options.ts';
import { writeRelay } from '../cli/hook-relay.ts';
import { pluginServers, writePlugins, writeServers } from '../cli/plugins.ts';
import { type SkillFormat, writeSkills } from '../cli/skills.ts';
import { runCliTurn, type Login } from '../cli/run-turn.ts';
import { cliVersion } from '../cli/version.ts';
import { runsUnattended } from '../tool-rules.ts';
import { CONFIG_FILE, connectorConfig, forgetTools } from './connectors.ts';
import { readAntigravityLimits } from './live-limits.ts';
import { CLI_ENV, loginFiles } from './login-file.ts';
import { ANTIGRAVITY_MODELS } from './models.ts';
import { filesRead, permissions, reads } from './permissions.ts';
import {
  antigravityEvents,
  HOOK_EVENTS,
  hookGroup,
  relayAntigravityHook,
  writeAntigravityAgents,
} from './plugins.ts';
import { connectAntigravity } from './protocol.ts';
import { startAntigravitySignIn } from './sign-in.ts';

const KIND = 'antigravity';
const NAME = { label: 'Antigravity', binary: 'agy' };
/** The content of the token file that `agy login` writes. The CLI renews it by itself, each hour. */
const TOKEN = 'YOKE_AGY_TOKEN';
const API_KEY = 'GEMINI_API_KEY';
const LOGIN_VARIABLES = [TOKEN, API_KEY];
const HOOKS_FILE = '.gemini/config/hooks.json';
const SETTINGS_FILE = '.gemini/antigravity-cli/settings.json';

/** Antigravity has no tool for skills: it reads their files like others. */
const SKILLS: SkillFormat = { kind: KIND, directory: '.gemini/config/skills', reads: filesRead };

export function createAntigravityHarness(options: CliHarnessOptions = {}): HarnessAdapter {
  return {
    kind: KIND,
    capabilities: () => ({
      liveApproval: true,
      interrupt: true,
      resume: true,
      authModes: ['api_key', 'subscription_stored'],
      permissionModes: ['plan', 'ask', 'auto'],
      images: true,
      background: { messages: true, keepsBackground: false },
      plugins: { agents: true, hookEvents: [...HOOK_EVENTS] },
    }),
    models: () => ANTIGRAVITY_MODELS,
    version: () => cliVersion(NAME, options),
    startSignIn: startAntigravitySignIn,
    readLimitsWithCli: readAntigravityLimits,
    prepare: async (turn) => {
      const home = harnessHome(turn, KIND);
      await forgetTools(home);
      await writePlugins(turn, KIND);
      await writeSkills(turn, SKILLS);
      await writeAntigravityAgents(turn);
      await writeServers(turn, { kind: KIND, login: LOGIN_VARIABLES });
      if (antigravityEvents(turn).length > 0) await writeRelay(home);
      await writeHomeFiles(home, [
        connectorConfig(turn.gatewayUrl, pluginServers(turn, KIND)),
        { path: SETTINGS_FILE, content: JSON.stringify(settings(turn)) },
        {
          path: HOOKS_FILE,
          content: JSON.stringify({ ...(await withoutHooks(turn)), ...hookGroup(turn, home) }),
        },
      ]);
    },
    run: (turn, control) =>
      runCliTurn(
        turn,
        control,
        options,
        {
          ...{ kind: KIND, configFile: CONFIG_FILE, reads, skills: SKILLS },
          ...{ loginVariables: LOGIN_VARIABLES, relayHook: relayAntigravityHook },
        },
        ({ text }) => ({
          name: NAME,
          args: ['acp'],
          login: login(turn.secretEnv),
          connect: (io) =>
            connectAntigravity(io, {
              text,
              images: turn.images ?? [],
              cwd: turn.workdir,
              home: harnessHome(turn, KIND),
              sessionId: turn.harnessSessionId,
              model: turn.model,
              effort: turn.reasoningEffort,
              rules: turn.toolRules,
              servers: [
                ...(turn.gatewayUrl === null ? [] : ['yoke']),
                ...pluginServers(turn, KIND).map(({ key }) => key),
              ],
              subscribed: Boolean(turn.secretEnv[TOKEN]),
            }),
        }),
      ),
  };
}

function login(secretEnv: Readonly<Record<string, string>>): Login {
  const token = secretEnv[TOKEN];
  if (token) {
    return fileLogin({ ...without(secretEnv, LOGIN_VARIABLES), ...CLI_ENV }, loginFiles(token));
  }
  if (!secretEnv[API_KEY]) return missingLogin(NAME, LOGIN_VARIABLES);
  return fileLogin({ ...secretEnv, ...CLI_ENV }, {});
}

const settings = (turn: TurnContext) => ({
  // Another one lets a model decide about permissions.
  agentMode: '',
  sharedServer: 'off',
  permissions: permissions(
    turn.toolRules,
    turn.permissionMode === 'plan',
    pluginServers(turn, KIND).map(({ key }) => key),
  ),
  // The key alone has no effect.
  ...(!turn.secretEnv[TOKEN] && { modelProvider: 'gemini' }),
});

/**
 * A repository can bring commands that run at every step, which nobody is asked about. No setting turns them
 * all off, but one of the same name in HOME turns off each.
 */
async function withoutHooks(turn: TurnContext): Promise<Record<string, { enabled: false }>> {
  if (runsUnattended(turn)) return {};
  const file = await readFile(join(turn.workdir, '.agents/hooks.json'), 'utf8').catch(() => '');
  const names = Object.keys(parseObject(file) ?? {});
  return Object.fromEntries(names.map((name) => [name, { enabled: false }]));
}
