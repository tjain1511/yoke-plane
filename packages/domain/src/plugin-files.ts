import {
  type FoundPlugin,
  GitHostKind,
  hasPlaceholder,
  MAX_PLUGIN_FILES,
  MAX_PLUGIN_PARTS,
  MAX_PLUGIN_TEXT,
  type PluginAgent,
  type PluginCommand,
  type PluginContents,
  PluginFilePath,
  type PluginHook,
  PluginHookEvent,
  PluginName,
  type PluginPackage,
  PluginPackage as PluginPackageSchema,
  PluginPartName,
  type PluginServer,
  type PluginSkill,
  SkillGitSource,
} from '@yoke/contracts';
import { oneLine, parseFrontMatter } from './skill-markdown.ts';
import { CREDENTIAL, decodeText, findSkills, type FolderFile, skillNameFrom } from './skills.ts';

/**
 * Reads folders in the form of Claude Code plugins, and what the other harnesses have in common with it, into
 * the one form of the platform (ADR 0047). Whatever is left out is named, with the reason.
 */

export interface PluginSourceFile extends FolderFile {
  content: Uint8Array;
}
export interface FoundPackage {
  found: FoundPlugin;
  /** Null when it cannot be added. */
  package: PluginPackage | null;
}
export interface ReadPluginsOptions {
  maxBytes: number;
  /** SHA-256 in hexadecimal. */
  hash: (content: Uint8Array | string) => string;
  /** What the folder is called where it comes from. */
  folderName?: string | undefined;
}

/** Plugins that are shown of one repository or upload. */
export const MAX_FOUND_PLUGINS = 100;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');
const listOf = (value: unknown): unknown[] =>
  value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];

const LITTER = /(?:^|\/)(?:\.git|\.DS_Store|__MACOSX|Thumbs\.db|__pycache__)(?:\/|$)/;
/** Where the harnesses look for what a plugin says about itself. The first one counts. */
const MANIFESTS = [
  '.claude-plugin/plugin.json',
  'plugin.json',
  '.codex-plugin/plugin.json',
  '.antigravity-plugin/plugin.json',
];
const MARKETPLACES = ['.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json'];
/** What makes a folder a plugin that says nothing about itself. */
const PARTS = /^(?:skills\/.+\/SKILL\.md|commands\/.+\.md|agents\/.+\.md|hooks\/hooks\.json|\.mcp\.json)$/i;

function parseJson(file: PluginSourceFile | undefined): Json | undefined {
  try {
    const value: unknown = file && JSON.parse(decodeText(file.content) ?? '');
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** A path from the root of something: `./a/b/` is `a/b`. Undefined when it leads out of it. */
function innerPath(path: string): string | undefined {
  const parts = path.split('/').filter((part) => part !== '' && part !== '.');
  return parts.includes('..') || path.startsWith('/') || path.includes('\\') ? undefined : parts.join('/');
}

/** The plugins of a folder: those that its marketplace file lists, the folder itself, or those further down. */
export function readPlugins(
  all: readonly PluginSourceFile[],
  options: ReadPluginsOptions,
): { items: FoundPackage[]; truncated: boolean } {
  const files = all.filter(({ path }) => !LITTER.test(path));
  const byPath = new Map(files.map((file) => [file.path, file]));
  const read = (path: string, entry?: Json) => readPluginFolder(files, path, entry, options);

  const marketplace = MARKETPLACES.map((path) => parseJson(byPath.get(path))).find((file) =>
    Array.isArray(file?.['plugins']),
  );
  if (marketplace) {
    const metadata = marketplace['metadata'];
    const root = isObject(metadata) ? textOf(metadata['pluginRoot']) : '';
    const entries = listOf(marketplace['plugins']).filter(isObject);
    const items = entries.slice(0, MAX_FOUND_PLUGINS).map((entry) => {
      const place = placeOf(entry, root);
      return 'path' in place ? read(place.path, entry) : elsewhere(entry, place);
    });
    return { items, truncated: entries.length > MAX_FOUND_PLUGINS };
  }

  const isPlugin = MANIFESTS.some((path) => byPath.has(path)) || files.some(({ path }) => PARTS.test(path));
  if (isPlugin) return { items: [read('')], truncated: false };
  const folders = new Set<string>();
  for (const { path } of files) {
    // `plugin.json` is also the end of the longer ones.
    const [manifest] = MANIFESTS.filter((name) => path.endsWith(`/${name}`)).sort(
      (a, b) => b.length - a.length,
    );
    if (manifest !== undefined) folders.add(path.slice(0, -manifest.length - 1));
  }
  // None inside another: that one belongs to the outer.
  const roots = [...folders].sort().filter((path) => ![...folders].some((one) => path.startsWith(`${one}/`)));
  return {
    items: roots.slice(0, MAX_FOUND_PLUGINS).map((path) => read(path)),
    truncated: roots.length > MAX_FOUND_PLUGINS,
  };
}

type Place = { path: string } | { source: SkillGitSource } | { problem: string };

/** Where the entry of a marketplace file says that the plugin is. */
function placeOf(entry: Json, pluginRoot: string): Place {
  const { source } = entry;
  const inside = (path: string): Place => {
    const inner = innerPath(path);
    return inner === undefined
      ? { problem: 'Its place in the marketplace file is not one inside of the repository.' }
      : { path: inner };
  };
  if (typeof source === 'string') {
    return inside(
      source === '.' || source.startsWith('./') ? source : `${pluginRoot}/./${source}`.replace(/^\/+/, ''),
    );
  }
  if (!isObject(source)) return { problem: 'The marketplace file does not say where it is.' };
  const kind = textOf(source['source']);
  if (kind === 'local') return inside(textOf(source['path']));
  if (kind === 'github' || kind === 'url' || kind === 'git-subdir') {
    const address = textOf(source['url']);
    if (kind === 'url' && (address === '' || address.startsWith('.'))) return inside(address);
    const url =
      kind === 'github'
        ? `https://github.com/${textOf(source['repo'])}`
        : /^[\w.-]+\/[\w.-]+$/.test(address)
          ? `https://github.com/${address}`
          : address.replace(/\.git$/, '');
    const host = GitHostKind.options.find((one) => {
      try {
        return new URL(url).hostname === `${one}.com`;
      } catch {
        return false;
      }
    });
    const ref = textOf(source['sha']) || textOf(source['ref']);
    const parsed = SkillGitSource.safeParse({
      ...{ host, url, path: innerPath(textOf(source['path'])) ?? '' },
      ...(ref !== '' && { ref }),
    });
    return parsed.success
      ? { source: parsed.data }
      : { problem: 'It is in a repository of a host that is not supported here.' };
  }
  return { problem: `It comes from “${kind || 'nowhere'}”, and only repositories are supported.` };
}

function elsewhere(entry: Json, place: Exclude<Place, { path: string }>): FoundPackage {
  return {
    found: {
      path: '',
      name: skillNameFrom(textOf(entry['name'])),
      description: oneLine(textOf(entry['description'])).slice(0, 1_000),
      elsewhere: 'source' in place ? place.source : null,
      contents: null,
      ...{ fileCount: 0, bytes: 0 },
      problem: 'problem' in place ? place.problem : null,
    },
    package: null,
  };
}

/** Collects what is left out, and why. Each sentence once. */
class Notes {
  readonly all: string[] = [];
  add(sentence: string): void {
    if (this.all.length < 200 && !this.all.includes(sentence)) this.all.push(sentence.slice(0, 500));
  }
}

function readPluginFolder(
  all: readonly PluginSourceFile[],
  folder: string,
  entry: Json | undefined,
  { maxBytes, hash, folderName }: ReadPluginsOptions,
): FoundPackage {
  const prefix = folder === '' ? '' : `${folder}/`;
  const notes = new Notes();
  const files = all
    .filter(({ path }) => path.startsWith(prefix))
    .map((file) => ({ ...file, path: file.path.slice(prefix.length) }))
    .filter(({ path }) => {
      if (PluginFilePath.safeParse(path).success) return true;
      notes.add(`A file whose name cannot be used: ${JSON.stringify(path).slice(0, 200)}.`);
      return false;
    });
  const own = MANIFESTS.map((path) => parseJson(files.find((file) => file.path === path))).find(
    (file) => typeof file?.['name'] === 'string',
  );
  const manifest = own ?? entry ?? {};
  const bytes = files.reduce((sum, { content }) => sum + content.length, 0);
  const found = {
    path: folder,
    // Whoever adds it can give it another one.
    name:
      [textOf(own?.['name']), textOf(entry?.['name']), folder.split('/').at(-1) ?? '', folderName ?? '']
        .map(skillNameFrom)
        .find((name) => name !== '') ?? 'plugin',
    description: oneLine(textOf(manifest['description']) || textOf(entry?.['description'])).slice(0, 1_000),
    elsewhere: null,
    ...{ fileCount: files.length, bytes },
  };
  const refuse = (problem: string): FoundPackage => ({
    found: { ...found, contents: null, problem },
    package: null,
  });
  if (files.length === 0) return refuse('There are no files in its folder.');
  if (files.length > MAX_PLUGIN_FILES) return refuse(`It has more than ${count(MAX_PLUGIN_FILES)} files.`);
  if (bytes > maxBytes) {
    return refuse(`It has ${count(kib(bytes))} KiB, and ${count(kib(maxBytes))} KiB are allowed.`);
  }
  if (!PluginName.safeParse(found.name).success) return refuse('It has no name that can be used.');

  const reader = new FolderReader(files, manifest, notes);
  const { skills, asCommands } = reader.skills();
  const parts = {
    skills,
    commands: unique('command', [...reader.commands(), ...asCommands], notes),
    agents: reader.agents(),
    hooks: reader.hooks(),
    ...reader.servers(),
  };
  reader.others();
  for (const { path, content } of files) {
    const text = content.length > 1024 * 1024 ? null : decodeText(content);
    if (text !== null && CREDENTIAL.test(text)) {
      notes.add(`${path} has what looks like a credential. Whoever uses the plugin can read it.`);
    }
  }
  const { remoteServers, ...packed } = parts;
  const plugin = PluginPackageSchema.safeParse({
    name: found.name,
    ...packed,
    files: files.map(({ path, executable, content }) => ({
      path,
      executable,
      content: Buffer.from(content).toString('base64'),
    })),
  });
  if (!plugin.success) {
    const [issue] = plugin.error.issues;
    return refuse(`It cannot be used: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}.`);
  }
  const scripts = files
    .filter(isScript)
    .map(({ path, content }) => ({ path, digest: hash(content) }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  const { hooks, servers } = plugin.data;
  const contents: PluginContents = {
    description: found.description,
    version: textOf(manifest['version']).slice(0, 100) || null,
    skills: skills.map(({ name, description }) => ({ name, description })),
    commands: parts.commands.map(({ instructions: _text, ...command }) => command),
    agents: parts.agents.map(({ name, description }) => ({ name, description })),
    ...{ hooks, servers, remoteServers, scripts },
    notes: notes.all,
    runs: hooks.length + servers.length === 0 ? null : hash(JSON.stringify({ hooks, servers, scripts })),
  };
  const empty = [skills, parts.commands, parts.agents, hooks, servers, remoteServers].every(
    (list) => list.length === 0,
  );
  if (empty) return refuse('It has nothing that a session can use.');
  return { found: { ...found, contents, problem: null }, package: plugin.data };
}

const kib = (bytes: number) => Math.ceil(bytes / 1024);
const count = (value: number) => value.toLocaleString('en');

/** Everything that a hook or a server could run by its name. */
function isScript({ path, executable, content }: PluginSourceFile): boolean {
  return (
    executable ||
    /\.(?:sh|bash|zsh|fish|js|mjs|cjs|jsx|ts|mts|cts|tsx|py|rb|pl|php|lua|ps1|cmd|bat|wasm|jar)$/i.test(
      path,
    ) ||
    /^(?:hooks|scripts|bin|servers?|lib|src|dist)\//.test(path) ||
    (content[0] === 0x23 && content[1] === 0x21)
  );
}

function unique<T extends { name: string }>(what: string, parts: readonly T[], notes: Notes): T[] {
  const names = new Set<string>();
  return parts.filter(({ name }) => {
    if (names.size !== names.add(name).size) return true;
    notes.add(`Another ${what} with the name ${name}.`);
    return false;
  });
}

/** Moments that harnesses know and no session has, or in which a plugin has no say. */
const UNSUPPORTED_EVENTS: Record<string, string> = {
  PermissionRequest: 'people and rules answer the questions of an agent, never a plugin',
  SessionEnd: 'a session here has no such moment on its machine',
  Notification: 'nobody is notified on the machine',
};
/** Fields of a subagent that would give it rights or run something. */
const AGENT_FIELDS = new Set(['name', 'description', 'tools', 'disallowedtools', 'model', 'color']);
const COMMAND_FIELDS = new Set(['name', 'description', 'argument-hint', 'arguments']);
/** Said about a part, without any effect. */
const HARMLESS = new Set(['license', 'version', 'author', 'metadata', 'compatibility', 'tags', 'title']);

class FolderReader {
  readonly #files: readonly PluginSourceFile[];
  readonly #manifest: Json;
  readonly #notes: Notes;

  constructor(files: readonly PluginSourceFile[], manifest: Json, notes: Notes) {
    this.#files = files;
    this.#manifest = manifest;
    this.#notes = notes;
  }

  #file(path: string): PluginSourceFile | undefined {
    return this.#files.find((file) => file.path === path);
  }

  /** The Markdown files at the paths of a field, or else in the usual folder, each with its name. */
  #markdown(field: string, directory: string): { name: string; file: PluginSourceFile }[] {
    const named = listOf(this.#manifest[field]).filter((path) => typeof path === 'string');
    const roots = named.length > 0 ? named : [directory];
    return roots.flatMap((path) => {
      const root = innerPath(path);
      if (root === undefined) return [];
      const single = this.#file(root);
      if (single) return [{ name: baseName(root), file: single }];
      const prefix = root === '' ? '' : `${root}/`;
      return this.#files
        .filter((file) => file.path.startsWith(prefix) && /\.md$/i.test(file.path))
        .filter((file) => !/(?:^|\/)(?:README|SKILL)\.md$/i.test(file.path))
        .map((file) => ({
          name: file.path.slice(prefix.length).replace(/\.md$/i, '').replaceAll('/', ':'),
          file,
        }));
    });
  }

  /** The text of a part, with its front matter read. */
  #read(what: string, name: string, file: PluginSourceFile, known: ReadonlySet<string>) {
    const source = decodeText(file.content);
    if (source === null) {
      this.#notes.add(`The ${what} ${name}: its file is not text in UTF-8.`);
      return undefined;
    }
    if (!PluginPartName.safeParse(name).success) {
      this.#notes.add(`The ${what} ${name.slice(0, 100)}: its name is not one that can be used.`);
      return undefined;
    }
    const { fields, body } = parseFrontMatter(source);
    if (body === '' || body.length > MAX_PLUGIN_TEXT) {
      this.#notes.add(`The ${what} ${name}: it has ${body === '' ? 'no text' : 'too much text'}.`);
      return undefined;
    }
    const lower = new Map([...fields].map(([key, value]) => [key.toLowerCase(), value]));
    const left = [...fields.keys()].filter((key) => {
      const field = key.toLowerCase();
      return !known.has(field) && !HARMLESS.has(field);
    });
    if (left.length > 0) {
      this.#notes.add(`The ${what} ${name}: what it says about ${left.join(', ')} has no effect.`);
    }
    return { fields: lower, body };
  }

  skills(): { skills: PluginSkill[]; asCommands: PluginCommand[] } {
    const roots = ['skills', ...listOf(this.#manifest['skills']).map(textOf)]
      .filter((path) => path !== '')
      .map(innerPath)
      .filter((path) => path !== undefined);
    const inFolders = [...new Set(roots)].flatMap((root) => {
      const prefix = root === '' ? '' : `${root}/`;
      return findSkills(this.#files.filter(({ path }) => path.startsWith(prefix)));
    });
    const entries =
      inFolders.length > 0 ? inFolders : findSkills(this.#files.filter(({ path }) => path === 'SKILL.md'));
    const skills: PluginSkill[] = [];
    const asCommands: PluginCommand[] = [];
    const known = new Set([
      ...COMMAND_FIELDS,
      ...['when_to_use', 'when-to-use', 'whentouse', 'disable-model-invocation', 'user-invocable'],
    ]);
    const seen = new Set<string>();
    for (const { path: directory, skillFile } of entries) {
      if (seen.has(directory)) continue;
      seen.add(directory);
      const source = parseFrontMatter(decodeText(skillFile.content) ?? '');
      const name = oneLine(source.fields.get('name') ?? '') || baseName(directory) || 'skill';
      const read = this.#read('skill', name, skillFile, known);
      if (!read) continue;
      const { fields, body } = read;
      const when = fields.get('when_to_use') ?? fields.get('when-to-use') ?? fields.get('whentouse') ?? '';
      const description = oneLine(`${fields.get('description') ?? ''} ${when}`).slice(0, 2_000);
      const root = ['${CLAUDE_PLUGIN_ROOT}', directory].filter((part) => part !== '').join('/');
      const instructions = body.replaceAll('${CLAUDE_SKILL_DIR}', root);
      if (oneLine(fields.get('disable-model-invocation') ?? '') === 'true') {
        // Only people start these. They are commands, whose files are in a folder.
        asCommands.push({
          ...{ name, description, argumentHint: hintOf(fields) },
          instructions: `Base directory for this skill: ${root}\n\n${instructions}`,
        });
      } else if (description === '') this.#notes.add(`The skill ${name}: it does not say what it is for.`);
      else skills.push({ name, description, instructions, directory });
    }
    return { skills: unique('skill', skills, this.#notes).slice(0, MAX_PLUGIN_PARTS), asCommands };
  }

  commands(): PluginCommand[] {
    const field = this.#manifest['commands'];
    const commands: PluginCommand[] = [];
    if (isObject(field)) {
      for (const [name, value] of Object.entries(field)) {
        const command = isObject(value) ? value : {};
        const path = innerPath(textOf(command['source']));
        const file =
          typeof command['content'] === 'string'
            ? { path: name, executable: false, content: new TextEncoder().encode(command['content']) }
            : path === undefined
              ? undefined
              : this.#file(path);
        if (!file) {
          this.#notes.add(`The command ${name}: its file is not there.`);
          continue;
        }
        const read = this.#command(name, file);
        if (!read) continue;
        commands.push({
          ...read,
          description: oneLine(textOf(command['description'])).slice(0, 2_000) || read.description,
          argumentHint: oneLine(textOf(command['argumentHint'])).slice(0, 200) || read.argumentHint,
        });
      }
      return commands;
    }
    for (const { name, file } of this.#markdown('commands', 'commands')) {
      const read = this.#command(name, file);
      if (read) commands.push(read);
    }
    return commands;
  }

  #command(name: string, file: PluginSourceFile): PluginCommand | undefined {
    const read = this.#read('command', name, file, COMMAND_FIELDS);
    if (!read) return undefined;
    const { fields, body } = read;
    const first = body.split('\n').find((line) => line.trim() !== '') ?? '';
    return {
      name,
      description: oneLine(fields.get('description') ?? first.replace(/^#+\s*/, '')).slice(0, 2_000),
      argumentHint: hintOf(fields),
      instructions: body,
    };
  }

  agents(): PluginAgent[] {
    const agents = this.#markdown('agents', 'agents').flatMap(({ name, file }): PluginAgent[] => {
      const read = this.#read('subagent', name, file, AGENT_FIELDS);
      if (!read) return [];
      const { fields, body } = read;
      const tools = fields.get('tools');
      const model = oneLine(fields.get('model') ?? '').slice(0, 200);
      return [
        {
          name,
          description: oneLine(fields.get('description') ?? '').slice(0, 2_000) || name,
          instructions: body,
          tools: tools === undefined ? null : names(tools),
          disallowedTools: names(fields.get('disallowedtools') ?? ''),
          model: model === '' || model === 'inherit' ? null : model,
        },
      ];
    });
    return unique('subagent', agents, this.#notes).slice(0, MAX_PLUGIN_PARTS);
  }

  /** What a field says itself, and what the files say that it or the platform names. */
  #configs(field: string, usual: readonly string[]): Json[] {
    const inline: Json[] = [];
    const paths = new Set(usual.filter((path) => this.#file(path)).slice(0, 1));
    for (const value of listOf(this.#manifest[field])) {
      if (isObject(value)) inline.push(value);
      const path = typeof value === 'string' ? innerPath(value) : undefined;
      if (path !== undefined) paths.add(path);
    }
    for (const path of paths) {
      const parsed = parseJson(this.#file(path));
      if (parsed) inline.push(parsed);
      else this.#notes.add(`${path} cannot be read.`);
    }
    return inline;
  }

  hooks(): PluginHook[] {
    const hooks: PluginHook[] = [];
    for (const config of this.#configs('hooks', ['hooks/hooks.json'])) {
      const events = isObject(config['hooks']) ? config['hooks'] : config;
      for (const [name, groups] of Object.entries(events)) {
        if (!Array.isArray(groups)) continue;
        const event = PluginHookEvent.safeParse(name).data;
        if (!event) {
          const reason = UNSUPPORTED_EVENTS[name] ?? 'no session here has this moment';
          this.#notes.add(`Hooks for ${name}: ${reason}.`);
          continue;
        }
        for (const group of groups.filter(isObject)) {
          for (const handler of listOf(group['hooks']).filter(isObject)) {
            const hook = this.#hook(event, textOf(group['matcher']), handler);
            if (hook) hooks.push(hook);
          }
        }
      }
    }
    return hooks.slice(0, MAX_PLUGIN_PARTS);
  }

  #hook(event: PluginHookEvent, matcher: string, handler: Json): PluginHook | undefined {
    const leave = (reason: string): PluginHook | undefined => {
      this.#notes.add(`A hook for ${event}: ${reason}.`);
      return undefined;
    };
    const type = textOf(handler['type']) || 'command';
    if (type !== 'command') return leave(`only commands are supported, and it is of the type ${type}`);
    const shell = textOf(handler['shell']) || 'bash';
    if (shell !== 'bash') return leave(`it needs ${shell}`);
    if (handler['if'] !== undefined) {
      return leave('it runs only under a condition (`if`), which cannot be checked here');
    }
    const command = textOf(handler['command']).trim();
    if (command === '') return leave('it has no command');
    if (event !== 'SessionStart' && !isPattern(matcher)) return leave('its matcher is not a pattern');
    const args = handler['args'];
    const timeout = Number(handler['timeout'] ?? 600);
    return {
      ...{ event, matcher: matcher === '*' ? '' : matcher, command: options(command) },
      args: Array.isArray(args) ? args.map(textOf).map(options) : null,
      async: handler['async'] === true || handler['asyncRewake'] === true,
      timeoutSeconds: Number.isFinite(timeout) && timeout > 0 ? Math.min(timeout, 3_600) : 600,
    };
  }

  servers(): { servers: PluginServer[]; remoteServers: PluginContents['remoteServers'] } {
    const servers: PluginServer[] = [];
    const remoteServers: PluginContents['remoteServers'] = [];
    for (const config of this.#configs('mcpServers', ['.mcp.json', 'mcp.json'])) {
      const entries = isObject(config['mcpServers']) ? config['mcpServers'] : config;
      for (const [name, value] of Object.entries(entries)) {
        if (!isObject(value) || name.startsWith('$')) continue;
        if (!PluginPartName.safeParse(name).success || name.includes(':')) {
          this.#notes.add(`The MCP server ${name.slice(0, 100)}: its name is not one that can be used.`);
          continue;
        }
        const url = textOf(value['url']) || textOf(value['serverUrl']);
        const command = textOf(value['command']);
        if (command !== '') servers.push(this.#server(name, command, value));
        else if (url.length > 2_000) this.#notes.add(`The MCP server ${name}: its address is too long.`);
        else if (url !== '') {
          const headers = isObject(value['headers']) ? Object.keys(value['headers']) : [];
          remoteServers.push({ name, url, headers: headers.slice(0, 20).map((one) => one.slice(0, 100)) });
          this.#notes.add(this.#remoteNote(name, url, textOf(value['type'])));
        } else this.#notes.add(`The MCP server ${name}: it has neither a command nor an address.`);
      }
    }
    return {
      servers: unique('MCP server', servers, this.#notes).slice(0, MAX_PLUGIN_PARTS),
      remoteServers: unique('MCP server', remoteServers, this.#notes).slice(0, MAX_PLUGIN_PARTS),
    };
  }

  #remoteNote(name: string, url: string, type: string): string {
    const what = `The MCP server ${name}`;
    if (hasPlaceholder({ url })) {
      return `${what}: its address has a value of the machine in it. Add it as a connector of its own, with the whole address.`;
    }
    const old = type === 'sse' ? ' It names an older way to connect, which connectors do not speak.' : '';
    return `${what}: it is at an address. Sessions get it once somebody adds a connector for it.${old}`;
  }

  #server(name: string, command: string, value: Json): PluginServer {
    const env = isObject(value['env']) ? value['env'] : {};
    const server = {
      name,
      command: options(command),
      args: listOf(value['args']).map(String).map(options),
      env: Object.fromEntries(
        Object.entries(env)
          .filter(([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
          .map(([key, text]) => [key, options(String(text))]),
      ),
    };
    const needs = new Set<string>();
    for (const text of [server.command, ...server.args, ...Object.values(server.env)]) {
      for (const [, variable = ''] of text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
        if (!GIVEN.has(variable)) needs.add(variable);
      }
    }
    if (value['cwd'] !== undefined) {
      this.#notes.add(
        `The MCP server ${name}: it starts in the folder of the session, not in one of its own.`,
      );
    }
    return { ...server, needs: [...needs] };
  }

  /** What only one harness has, or what nobody could agree to. */
  others(): void {
    const has = (field: string, path: RegExp) =>
      this.#manifest[field] !== undefined || this.#files.some((file) => path.test(file.path));
    const kinds: [string, boolean][] = [
      ['Language servers', has('lspServers', /^\.lsp\.json$/)],
      ['Output styles', has('outputStyles', /^output-styles\//)],
      ['Themes', has('themes', /^themes\//)],
      ['Monitors', has('monitors', /^monitors\//)],
      ['Workflows', has('workflows', /^workflows\//)],
      ['Channels', has('channels', /^$/)],
      ['Commands for the PATH of the agent (bin)', has('bin', /^bin\//)],
      ['Settings', has('settings', /^settings\.json$/)],
    ];
    for (const [kind, there] of kinds) if (there) this.#notes.add(`${kind}: sessions do not take them.`);
    if (listOf(this.#manifest['dependencies']).length > 0) {
      this.#notes.add('It says that it needs other plugins. Add those too.');
    }
    if (this.#manifest['userConfig'] !== undefined) {
      this.#notes.add(
        'It asks for values of its own. Give them to the session as variables with names like CLAUDE_PLUGIN_OPTION_NAME.',
      );
    }
  }
}

/** Variables that every plugin gets from the platform. */
const GIVEN = new Set([
  'CLAUDE_PLUGIN_ROOT',
  'CLAUDE_PLUGIN_DATA',
  'CLAUDE_PROJECT_DIR',
  'PLUGIN_ROOT',
  'PLUGIN_DATA',
]);
/** Values that a person gives to a plugin have a variable each. */
const options = (text: string): string =>
  text.replace(
    /\$\{user_config\.([A-Za-z0-9_]+)\}/g,
    (_all, key: string) => `\${CLAUDE_PLUGIN_OPTION_${key.toUpperCase()}}`,
  );

const baseName = (path: string): string => (path.split('/').at(-1) ?? '').replace(/\.md$/i, '');
const hintOf = (fields: ReadonlyMap<string, string>): string =>
  oneLine(fields.get('argument-hint') ?? '').slice(0, 200);
/** `A, B`, `[A, B]`, or a line for each. A rule in brackets stays in one piece. */
const names = (text: string): string[] =>
  [...text.replace(/^\s*\[|\]\s*$/g, '').matchAll(/(?:[^\s,()]|\([^)]*\))+/g)]
    .map(([name]) => name.replace(/^["']|["']$/g, ''))
    .filter((name) => name !== '-' && name !== '')
    .slice(0, 200);

function isPattern(matcher: string): boolean {
  if (matcher === '' || matcher === '*') return true;
  try {
    new RegExp(matcher);
    return true;
  } catch {
    return false;
  }
}
