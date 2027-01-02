import type { HarnessAdapter, TurnContext } from '../adapter.ts';
import { harnessHome, writeHomeFiles } from '../cli/home.ts';
import { fileLogin, missingLogin, without } from '../cli/login.ts';
import type { CliHarnessOptions } from '../cli/options.ts';
import { writeRelay } from '../cli/hook-relay.ts';
import { isRemote, reportServers } from '../cli/machine-servers.ts';
import { pluginServers, startServer, writePlugins, writeServers } from '../cli/plugins.ts';
import { type SkillFormat, writeSkills } from '../cli/skills.ts';
import { runCliTurn, type Login } from '../cli/run-turn.ts';
import { asideNote, bringBack, setAside } from '../cli/set-aside.ts';
import { cliVersion } from '../cli/version.ts';
import { callReader } from './calls.ts';
import { admitted, CONFIG_FILE, connectorConfig, deliver, forgetTools } from './connectors.ts';
import { readAntigravityLimits } from './live-limits.ts';
import { API_KEY, CLI_ENV, LOGIN_VARIABLES, loginFiles, TOKEN } from './login-file.ts';
import { ANTIGRAVITY_MODELS } from './models.ts';
import { ownServers, planned, planTurn, type TurnPlan, whyMissing } from './own-servers.ts';
import { filesRead, permissions, reads } from './permissions.ts';
import { HOOK_EVENTS, hookGroup, relayAntigravityHook, writeAntigravityAgents } from './plugins.ts';
import { connectAntigravity } from './protocol.ts';
import { PROGRAM_FILES } from './repository.ts';
import { secretsOf } from './server-entry.ts';
import { antigravityServerSignIns } from './server-sign-ins.ts';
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
      compaction: { manual: true, instructions: true },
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
      await bringBack(turn, KIND);
      const plan = await planTurn(turn, options);
      const { used } = plan;
      await writePlugins(turn, KIND);
      await writeSkills(turn, SKILLS);
      await writeAntigravityAgents(turn);
      const others = used.flatMap(({ name, definition }) =>
        isRemote(definition) ? [] : [{ name, ...definition }],
      );
      await writeServers(turn, { kind: KIND, login: LOGIN_VARIABLES, others });
      await writeRelay(home);
      await writeHomeFiles(home, [
        connectorConfig(turn.gatewayUrl, pluginServers(turn, KIND), serversOfMachine(turn, plan)),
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
    ownServers: ownServers(options),
    serverSignIns: antigravityServerSignIns,
    run: async function* (given, control) {
      // The CLI does not take another access while it runs, so this is the time to see whether they are good.
      const { connectors, missing } = control.signal.aborted
        ? { connectors: [], missing: [] }
        : await admitted(given.connectors ?? [], given.renewConnector);
      const turn = { ...given, connectors };
      const servers = await planned(turn);
      const platform = [
        ...(turn.gatewayUrl === null ? [] : ['yoke']),
        ...pluginServers(turn, KIND).map(({ key }) => key),
      ];
      const others = [...servers.filter(({ state }) => state === 'new'), ...connectors];
      const readCall = callReader(harnessHome(turn, KIND), [...platform, ...others.map(({ name }) => name)]);
      yield* runCliTurn(
        turn,
        control,
        options,
        {
          ...{ kind: KIND, configFile: CONFIG_FILE, reads, skills: SKILLS },
          ...{ loginVariables: LOGIN_VARIABLES, relaysCalls: true, secretsOf, compactsAsTold: true },
          relayHook: (event, input, hooks, authorize) =>
            relayAntigravityHook(event, input, hooks, authorize, readCall),
          cleanUp: () => bringBack(turn, KIND),
        },
        async ({ text, compact }) => {
          const access = login(turn.secretEnv);
          await deliver(harnessHome(turn, KIND), connectors);
          // The last thing before the CLI starts, which looks for them at once.
          const { paths } = await setAside(turn, PROGRAM_FILES);
          return {
            name: NAME,
            args: ['acp'],
            login: access,
            connect: (io) =>
              connectAntigravity(io, {
                // A command has to come first.
                text: compact ? text : [...asideNote(paths), text].join('\n\n'),
                compact,
                images: turn.images ?? [],
                cwd: turn.workdir,
                home: harnessHome(turn, KIND),
                sessionId: turn.harnessSessionId,
                choice: turn,
                servers: platform,
                own: servers,
                whyMissing: (server) => whyMissing(turn, options, server),
                ...{ connectors, missing, readCall },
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
      );
    },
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
  permissions: permissions(turn.toolRules, [
    ...pluginServers(turn, KIND).map(({ key }) => key),
    ...own,
    ...(turn.connectors ?? []).map(({ name }) => name),
  ]),
  // The key alone has no effect.
  ...(!turn.secretEnv[TOKEN] && { modelProvider: 'gemini' }),
});

const serversOfMachine = (turn: TurnContext, { used, more }: TurnPlan): Record<string, object> =>
  Object.fromEntries(
    used.map(({ name, definition }): [string, object] => {
      if (isRemote(definition)) {
        const { url: serverUrl, headers, oauth } = definition;
        return [name, { ...more[name], serverUrl, headers, ...(name in more && { oauth }) }];
      }
      const { command, args } = startServer(turn, KIND, name);
      return [name, { ...more[name], command, args }];
    }),
  );
