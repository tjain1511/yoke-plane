import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { HarnessPlace } from '../adapter.ts';
import { directoriesOf, type FoundServer, readObject, serversIn } from '../cli/machine-servers.ts';
import { withVariables } from '../cli/plugins.ts';
import { kindOf, knownOf, type Unwanted } from '../cli/set-aside.ts';
import { LOGIN_VARIABLES } from './login-file.ts';
import { ANTIGRAVITY } from './permissions.ts';

/**
 * Antigravity starts what files of a repository name, in every mode and without a question: MCP servers,
 * and the hooks, servers and agents of plugins. It reads them again whenever they change, has no switch that
 * turns them off, and prefers them to what has the same name in HOME. So they are not there while it runs.
 */

/** Its folder for customizations, and the other names that it knows for it. */
const ROOTS = ['.agents', '.agent', '_agents', '_agent'];
const SERVERS = 'mcp_config.json';
/** In such a folder: what names programs, or other files that do. Agents can have servers and hooks. */
const PROGRAMS = [
  ...[SERVERS, 'hooks.json', 'plugins.json', 'agents.json', 'workflows.json', 'agents', 'workflows'],
];
/** What makes a folder a plugin, and names its programs. The rest stays, because a server may need it. */
const PLUGIN_MARKS = [
  ...[SERVERS, 'mcp.json', 'hooks.json'],
  ...['plugin.json', '.antigravity-plugin', '.gemini-plugin', '.claude-plugin', 'gemini-extension.json'],
];
/** Names another such folder, and variables for the environment. */
const PROJECT_FILE = ['.gemini', 'config.json'] as const;
const MAX_FILE = 256 * 1024;

const entriesOf = (path: string): Promise<string[]> => readdir(path).catch(() => []);

/** What is there of it, from `directory`. Of what is behind a link only the link. */
async function programsIn(directory: string): Promise<string[]> {
  const found: string[] = [];
  const visit = async (path: string, inside?: () => Promise<void>): Promise<void> => {
    const kind = await kindOf(join(directory, path));
    if (kind === undefined) return;
    if (kind === 'directory' && inside) await inside();
    else if (kind === 'link' || !inside) found.push(path);
  };
  const each = async (names: readonly string[], work: (name: string) => Promise<void>) => {
    for (const name of names) await work(name);
  };
  await visit(PROJECT_FILE[0], () => visit(PROJECT_FILE.join('/')));
  await each(ROOTS, (root) =>
    visit(root, async () => {
      await each(PROGRAMS, (name) => visit(`${root}/${name}`));
      const plugins = `${root}/plugins`;
      await visit(plugins, async () => {
        await each(await entriesOf(join(directory, plugins)), (plugin) =>
          visit(`${plugins}/${plugin}`, () =>
            each(PLUGIN_MARKS, (mark) => visit(`${plugins}/${plugin}/${mark}`)),
          ),
        );
      });
    }),
  );
  return found;
}

// ------------------------------------------------------------------ The servers among them

const Definition = z.looseObject({
  command: z.string().optional(),
  url: z.string().optional(),
  serverUrl: z.string().optional(),
  disabled: z.boolean().optional(),
  cwd: z.string().optional(),
  authProviderType: z.string().optional(),
});

/** In the words that other harnesses have for it. */
export function toFound(server: FoundServer): FoundServer[] {
  const definition = Definition.safeParse(server.definition).data;
  if (!definition) return [server];
  const { disabled, serverUrl, url = serverUrl, ...rest } = definition;
  if (disabled) return [];
  const isOfPerson = server.origin !== 'repository';
  if (isOfPerson && rest.authProviderType !== undefined) {
    // Of a program that looks for it in HOME, which is another one in a turn.
    const refusal = 'an account of the machine as its sign-in is not supported';
    return [{ ...server, definition: url === undefined ? rest : { ...rest, type: 'http', url }, refusal }];
  }
  if (!isOfPerson && rest.cwd !== undefined) {
    return [{ ...server, definition: rest, refusal: 'a directory of its own to run in is not supported' }];
  }
  // The CLI has it in its environment, and puts variables in.
  if (
    url !== undefined &&
    LOGIN_VARIABLES.some((name) => JSON.stringify(rest).includes(name) || url.includes(name))
  ) {
    return [{ ...server, definition: rest, refusal: 'it refers to the login of the harness' }];
  }
  return [{ ...server, definition: url === undefined ? rest : { ...rest, type: 'http', url } }];
}

const filled = (value: unknown, variables: Record<string, string>): unknown =>
  typeof value === 'string'
    ? withVariables(value, variables)
    : Array.isArray(value)
      ? value.map((one) => filled(one, variables))
      : typeof value === 'object' && value !== null
        ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, filled(one, variables)]))
        : value;

async function serversOf(directories: readonly string[]): Promise<FoundServer[]> {
  const all: FoundServer[] = [];
  for (const root of directories.flatMap((directory) => ROOTS.map((name) => join(directory, name)))) {
    if ((await kindOf(root)) !== 'directory') continue;
    all.push(...serversIn(await readObject(join(root, SERVERS), MAX_FILE), 'repository'));
    const plugins = join(root, 'plugins');
    if ((await kindOf(plugins)) !== 'directory') continue;
    for (const plugin of await entriesOf(plugins)) {
      const directory = join(plugins, plugin);
      if ((await kindOf(directory)) !== 'directory') continue;
      const servers = serversIn(await readObject(join(directory, SERVERS), MAX_FILE), 'repository');
      const variables = { PLUGIN_ROOT: directory };
      all.push(
        ...servers.map(({ name, definition, origin }) => ({
          ...{ name: `${plugin}_${name}`, origin, definition: filled(definition, variables) },
        })),
      );
    }
  }
  const first = all.filter(({ name }, index) => all.findIndex((one) => one.name === name) === index);
  return first.flatMap(toFound);
}

/** What the repository offers, also while it is set aside. */
export async function repositoryServersOf(place: HarnessPlace): Promise<FoundServer[]> {
  const aside = await knownOf(place, ANTIGRAVITY);
  return aside ? (aside.known as FoundServer[]) : serversOf(await directoriesOf(place.workdir));
}

/** All that names programs. What is known of them are the servers, which are offered. */
export const PROGRAM_FILES: Unwanted<FoundServer[]> = {
  kind: ANTIGRAVITY,
  files: [
    PROJECT_FILE.join('/'),
    ...ROOTS.flatMap((root) => [
      ...PROGRAMS.map((name) => `${root}/${name}`),
      ...PLUGIN_MARKS.map((mark) => `${root}/plugins/*/${mark}`),
    ]),
  ],
  find: programsIn,
  learn: serversOf,
};
