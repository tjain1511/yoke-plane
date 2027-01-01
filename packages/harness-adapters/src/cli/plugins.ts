import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { PluginAgent, PluginHookEvent, PluginServer } from '@yoke/contracts';
import type { TurnContext } from '../adapter.ts';
import { harnessHome } from './home.ts';
import { removeTree } from './tree.ts';

/** The files of plugins as they are. Named by `CLAUDE_PLUGIN_ROOT`, and never loaded from there by a CLI. */
const ROOTS = '.yoke-plugins';
/** What plugins keep between turns, for as long as the session has them. */
const DATA = '.yoke-plugin-data';
/** What starts their servers and passes on their hooks. */
export const RUN = '.yoke-run';

type Place = Pick<TurnContext, 'workdir' | 'stateDir'>;
export const pluginRoot = (turn: Place, kind: string, plugin: string): string =>
  join(harnessHome(turn, kind), ROOTS, plugin);
export const pluginData = (turn: Place, kind: string, plugin: string): string =>
  join(harnessHome(turn, kind), DATA, plugin);

/** The variables that hooks and servers of a plugin have, and that its texts can name. */
export const pluginVariables = (turn: Place, kind: string, plugin: string): Record<string, string> => {
  const root = pluginRoot(turn, kind, plugin);
  const data = pluginData(turn, kind, plugin);
  return {
    ...{ CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: turn.workdir },
    // As Codex calls the first two.
    ...{ PLUGIN_ROOT: root, PLUGIN_DATA: data },
  };
};

/** Puts the values of `${NAME}` in, for the names that are known. */
export const withVariables = (text: string, variables: Readonly<Record<string, string>>): string =>
  text.replace(/\$\{([A-Z_]+)\}/g, (whole, name: string) => variables[name] ?? whole);

/**
 * Writes the files of the plugins of a turn anew, and takes away those of others. A harness gets nothing from
 * there by itself: what it loads is rendered from the package.
 */
export async function writePlugins(turn: TurnContext, kind: string): Promise<void> {
  const home = harnessHome(turn, kind);
  const { plugins = [] } = turn;
  await removeTree(join(home, ROOTS));
  await removeTree(join(home, RUN));
  const names = new Set(plugins.map(({ name }) => name));
  for (const name of await readdir(join(home, DATA)).catch(() => [])) {
    if (!names.has(name)) await removeTree(join(home, DATA, name));
  }
  for (const { name, files } of plugins) {
    await mkdir(pluginData(turn, kind, name), { recursive: true, mode: 0o700 });
    const root = pluginRoot(turn, kind, name);
    for (const { path, executable, content } of files) {
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, Buffer.from(content, 'base64'), { mode: executable ? 0o555 : 0o444 });
    }
  }
}

/** Events before the message. The platform runs their hooks itself, before it starts a CLI. */
const BEFORE: readonly PluginHookEvent[] = ['SessionStart', 'UserPromptSubmit'];
/** The events of hooks in the plugins of a turn that only the harness knows of. */
export const nativeEvents = ({ plugins = [] }: Pick<TurnContext, 'plugins'>): PluginHookEvent[] =>
  [...new Set(plugins.flatMap(({ hooks }) => hooks.map(({ event }) => event)))].filter(
    (event) => !BEFORE.includes(event),
  );

// ------------------------------------------------------------------ Servers

export interface StartedServer {
  /** What the harness calls it. Its tools count as those of a connector with this name. */
  key: string;
  command: string;
  args: string[];
}

const serverKey = (plugin: string, server: string): string =>
  `plugin_${plugin}_${server}`.replace(/[^\w-]/g, '_');

/**
 * Starts a server with the environment of the CLI, without its login. Variables are put in only here, so that
 * no value of one is in a file.
 */
const SERVE = `import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
const all = JSON.parse(readFileSync(new URL('servers.json', import.meta.url), 'utf8'));
const { command, args, env, variables, login } = all[process.argv[2]];
const base = { ...process.env, ...variables };
for (const name of login) delete base[name];
const fill = (text) => text.replace(/\\$\\{([A-Za-z_]\\w*)(?::-([^}]*))?\\}/g, (_, name, other = '') => base[name] || other);
const own = Object.fromEntries(Object.entries(env).map(([name, value]) => [name, fill(value)]));
const child = spawn(fill(command), args.map(fill), { stdio: 'inherit', env: { ...base, ...own } });
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => child.kill(signal));
child.on('error', (error) => { console.error(error.message); process.exit(127); });
child.on('exit', (code) => process.exit(code ?? 1));
`;

export function pluginServers(turn: TurnContext, kind: string): StartedServer[] {
  return serversOf(turn).map(({ key }) => startServer(turn, kind, key));
}

const serversOf = ({
  plugins = [],
}: TurnContext): { key: string; plugin: string; server: PluginServer }[] => [
  ...new Map(
    plugins.flatMap(({ name: plugin, servers }) =>
      servers.map((server) => {
        const key = serverKey(plugin, server.name);
        return [key, { key, plugin, server }] as const;
      }),
    ),
  ).values(),
];

/** Started in the same way: the same variables, and not the login. */
export const startServer = (turn: Place, kind: string, key: string): StartedServer => ({
  ...{ key, command: process.execPath, args: [join(harnessHome(turn, kind), RUN, 'serve.mjs'), key] },
});

/** `login`: the variables that the CLI has its login in. `others`: servers that are of no plugin. */
export async function writeServers(
  turn: TurnContext,
  {
    kind,
    login,
    others = [],
  }: { kind: string; login: readonly string[]; others?: readonly Omit<PluginServer, 'needs'>[] },
): Promise<void> {
  const servers = serversOf(turn);
  if (servers.length === 0 && others.length === 0) return;
  const directory = join(harnessHome(turn, kind), RUN);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const all = servers.map(({ key, plugin, server: { command, args, env } }) => [
    key,
    { command, args, env, login, variables: pluginVariables(turn, kind, plugin) },
  ]);
  const own = others.map(({ name, command, args, env }) => [
    name,
    { command, args, env, login, variables: {} },
  ]);
  const content = JSON.stringify(Object.fromEntries([...all, ...own]));
  await writeFile(join(directory, 'servers.json'), content, { mode: 0o600 });
  await writeFile(join(directory, 'serve.mjs'), SERVE, { mode: 0o600 });
}

// ------------------------------------------------------------------ Subagents

const AGENT_FILES = 'yoke-plugin-';

/** One file for each subagent in a folder that the harness reads. Those of earlier turns go away. */
export async function writeAgents(
  turn: TurnContext,
  {
    kind,
    directory,
    extension,
    render,
  }: {
    kind: string;
    /** From its HOME. */
    directory: string;
    extension: string;
    render: (agent: PluginAgent & { fullName: string }) => string;
  },
): Promise<void> {
  const root = join(harnessHome(turn, kind), directory);
  for (const file of await readdir(root).catch(() => [])) {
    if (file.startsWith(AGENT_FILES)) await rm(join(root, file), { recursive: true, force: true });
  }
  for (const { name: plugin, agents } of turn.plugins ?? []) {
    const variables = pluginVariables(turn, kind, plugin);
    for (const agent of agents) {
      // Neither of the two takes a colon in a name.
      const fullName = `${plugin}_${agent.name}`.replace(/\W/g, '_').toLowerCase();
      const instructions = withVariables(agent.instructions, variables);
      await mkdir(root, { recursive: true, mode: 0o700 });
      await writeFile(
        join(root, `${AGENT_FILES}${fullName}${extension}`),
        render({ ...agent, instructions, fullName }),
        { mode: 0o600 },
      );
    }
  }
}

// ------------------------------------------------------------------ Commands

/** What a message says to use, before anything is put in its place. */
export interface UsedCommand {
  /** `plugin:command`. */
  command: string;
  text: string;
}

/**
 * A message that is a command of a plugin, `/plugin:command some words`, as the text of the command. The name
 * of a skill asks the agent to use that. The same for every harness: not all have commands.
 */
export function usedCommand(
  input: string,
  turn: Pick<TurnContext, 'plugins' | 'harnessSessionId'> & Place,
  kind: string,
): UsedCommand | undefined {
  const [, plugin = '', name = '', rest = ''] =
    /^\s*\/([a-z0-9-]+):([\w.:-]+)(?:\s+([\s\S]*))?$/.exec(input) ?? [];
  const found = turn.plugins?.find((one) => one.name === plugin);
  if (!found) return undefined;
  const command = `${plugin}:${name}`;
  const words = rest.trim();
  const written = found.commands.find((one) => one.name === name);
  if (written) {
    const variables = {
      ...pluginVariables(turn, kind, plugin),
      CLAUDE_SESSION_ID: turn.harnessSessionId ?? '',
    };
    return { command, text: withVariables(withArguments(written.instructions, words), variables) };
  }
  if (!found.skills.some((one) => one.name === name)) return undefined;
  return { command, text: [`Use the skill ${command}.`, words].filter(Boolean).join('\n\n') };
}

/** Splits like a shell: quotes hold words together. */
const argumentsOf = (words: string): string[] =>
  [...words.matchAll(/(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|((?:[^\s"'\\]|\\.)+|["'\\]))(\s*)/g)].reduce<{
    list: string[];
    open: boolean;
  }>(
    ({ list, open }, [, double, single, plain = '', space = '']) => {
      const part = single ?? (double ?? plain).replace(/\\(.)/g, '$1');
      if (open) list.push((list.pop() ?? '') + part);
      else list.push(part);
      return { list, open: space === '' };
    },
    { list: [], open: false },
  ).list;

/**
 * As Claude Code does it: `$ARGUMENTS`, `$ARGUMENTS[0]` and `$0`. An index without a word stays as it is, and
 * so does one after a backslash, which goes away. A text that names none gets them at its end.
 */
export function withArguments(text: string, words: string): string {
  const list = argumentsOf(words);
  let used = false as boolean;
  const filled = text.replace(
    /(\\)?\$(?:ARGUMENTS(?:\[(\d+)\])?|(\d+))(?!\w)/g,
    (whole, escaped: string | undefined, index?: string, short?: string) => {
      if (escaped) return whole.slice(1);
      const at = index ?? short;
      const value = at === undefined ? words : list[Number(at)];
      if (value === undefined) return whole;
      used = true;
      return value;
    },
  );
  return used || words === '' ? filled : `${filled}\n\nARGUMENTS: ${words}`;
}
