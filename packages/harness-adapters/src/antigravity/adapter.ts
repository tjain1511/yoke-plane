import type { HarnessAdapter, TurnContext } from '../adapter.ts';
import { harnessHome, writeHomeFiles } from '../cli/home.ts';
import { fileLogin, missingLogin, without } from '../cli/login.ts';
import type { CliHarnessOptions } from '../cli/options.ts';
import { writeRelay } from '../cli/hook-relay.ts';
import { isRemote, reportServers, type UsedServer } from '../cli/machine-servers.ts';
import { pluginServers, startServer, writePlugins, writeServers } from '../cli/plugins.ts';
import { type SkillFormat, writeSkills } from '../cli/skills.ts';
import { runCliTurn, type Login } from '../cli/run-turn.ts';
import { cliVersion } from '../cli/version.ts';
import { CONFIG_FILE, connectorConfig, forgetTools } from './connectors.ts';
import { readAntigravityLimits } from './live-limits.ts';
import { API_KEY, CLI_ENV, LOGIN_VARIABLES, loginFiles, TOKEN } from './login-file.ts';
import { ANTIGRAVITY_MODELS } from './models.ts';
import { ownServers, planned, planTurn } from './own-servers.ts';
import { filesRead, permissions, reads } from './permissions.ts';
import { HOOK_EVENTS, hookGroup, relayAntigravityHook, writeAntigravityAgents } from './plugins.ts';
import { connectAntigravity } from './protocol.ts';
import { bringBack, setAside } from './repository.ts';
import { startAntigravitySignIn } from './sign-in.ts';

const KIND = 'antigravity';
const NAME = { label: 'Antigravity', binary: 'agy' };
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
      // A turn before this one may have had no end.
      await bringBack(turn);
      const { used } = await planTurn(turn);
      await writePlugins(turn, KIND);
      await writeSkills(turn, SKILLS);
      await writeAntigravityAgents(turn);
      const others = used.flatMap(({ name, definition }) =>
        isRemote(definition) ? [] : [{ name, ...definition }],
      );
      await writeServers(turn, { kind: KIND, login: LOGIN_VARIABLES, others });
      await writeRelay(home);
      await writeHomeFiles(home, [
        connectorConfig(turn.gatewayUrl, pluginServers(turn, KIND), serversOfRepository(turn, used)),
        {
          path: SETTINGS_FILE,
          content: JSON.stringify(
            settings(
              turn,
              used.map(({ name }) => name),
            ),
          ),
        },
        { path: HOOKS_FILE, content: JSON.stringify(hookGroup(turn, home)) },
      ]);
    },
    ownServers,
    run: (turn, control) =>
      runCliTurn(
        turn,
        control,
        options,
        {
          ...{ kind: KIND, configFile: CONFIG_FILE, reads, skills: SKILLS },
          ...{ loginVariables: LOGIN_VARIABLES, relayHook: relayAntigravityHook, relaysCalls: true },
          cleanUp: () => bringBack(turn),
        },
        async ({ text }) => {
          const access = login(turn.secretEnv);
          const servers = await planned(turn);
          // The last thing before the CLI starts, which looks for them at once.
          const aside = await setAside(turn);
          return {
            name: NAME,
            args: ['acp'],
            login: access,
            connect: (io) =>
              connectAntigravity(io, {
                text: [...asideNote(aside), text].join('\n\n'),
                images: turn.images ?? [],
                cwd: turn.workdir,
                home: harnessHome(turn, KIND),
                sessionId: turn.harnessSessionId,
                choice: turn,
                servers: [
                  ...(turn.gatewayUrl === null ? [] : ['yoke']),
                  ...pluginServers(turn, KIND).map(({ key }) => key),
                ],
                own: servers,
                report: async (now) => {
                  if (!turn.servers) return;
                  await reportServers(harnessHome(turn, KIND), now, (all) => {
                    io.output.servers(all);
                  });
                },
                subscribed: Boolean(turn.secretEnv[TOKEN]),
              }),
          };
        },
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

const settings = (turn: TurnContext, own: readonly string[]) => ({
  // Another one lets a model decide about permissions.
  agentMode: '',
  sharedServer: 'off',
  permissions: permissions(turn.toolRules, [...pluginServers(turn, KIND).map(({ key }) => key), ...own]),
  // The key alone has no effect.
  ...(!turn.secretEnv[TOKEN] && { modelProvider: 'gemini' }),
});

const serversOfRepository = (turn: TurnContext, used: readonly UsedServer[]): Record<string, object> =>
  Object.fromEntries(
    used.map(({ name, definition }): [string, object] => {
      if (isRemote(definition)) return [name, { serverUrl: definition.url, headers: definition.headers }];
      const { command, args } = startServer(turn, KIND, name);
      return [name, { command, args }];
    }),
  );

/** The agent looks for files that the repository has, and should not write them anew. */
const MOST_NAMED = 20;
const asideNote = (paths: readonly string[]): string[] => {
  if (paths.length === 0) return [];
  const more = paths.length > MOST_NAMED ? [`and ${String(paths.length - MOST_NAMED)} more`] : [];
  return [
    `These files of the repository are set aside while you work, because they could start programs: ${[
      ...paths.slice(0, MOST_NAMED).map((path) => JSON.stringify(path)),
      ...more,
    ].join(', ')}. They come back afterwards. Do not write them anew. Git still has those that are in it.`,
  ];
};
