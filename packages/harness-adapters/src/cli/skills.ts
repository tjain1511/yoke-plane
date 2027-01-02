import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
import type { SkillPackage } from '@yoke/contracts';
import type { TurnContext } from '../adapter.ts';
import { harnessHome } from './home.ts';
import { pluginRoot, pluginVariables, withVariables } from './plugins.ts';
import { removeTree } from './tree.ts';
import type { ToolCall } from './turn-output.ts';

/** How one harness has its skills. Everything else about them is the same for all (ADR 0041). */
export interface SkillFormat {
  kind: string;
  /** Where it looks for the skills of its user, from its HOME. Never in the repository. */
  directory: string;
  /**
   * For a harness that loads plugins: the folder for the skills of one, from its HOME. It then puts the name
   * of the plugin in front itself. For others they are among the skills of the user, with the whole name.
   */
  ofPlugin?: (plugin: string) => string;
  /** For a harness that does more with the text than read it. */
  instructions?: (text: string) => string;
  /** The skill that a call names, for a harness with a tool of its own for them. */
  named?: (call: ToolCall) => string | undefined;
  /** The files that a call reads, when it does nothing else. */
  reads: (call: ToolCall) => readonly string[] | undefined;
}

/** What every harness takes as a description. */
const MAX_DESCRIPTION = 1024;
/** The names that were written last, so that skills which the agent made itself are left alone. */
const WRITTEN = '.yoke-skills.json';

/** A skill of the turn, with the folder it is written to. */
interface PlacedSkill extends SkillPackage {
  /** What the agent and the person call it: `plugin:skill` for one of a plugin. */
  shownAs: string;
  directory: string;
}

/** The skills of the turn and those of its plugins, which are the same to the agent. */
function placedSkills(turn: TurnContext, format: SkillFormat): PlacedSkill[] {
  const home = harnessHome(turn, format.kind);
  const root = join(home, format.directory);
  const own = (turn.skills ?? []).map((skill) => ({
    ...skill,
    shownAs: skill.name,
    directory: join(root, skill.name),
  }));
  const ofPlugins = (turn.plugins ?? []).flatMap(({ name: plugin, skills, files }) =>
    skills.map(({ name, description, instructions, directory: folder }) => {
      const shownAs = `${plugin}:${name}`;
      const directory = format.ofPlugin
        ? join(home, format.ofPlugin(plugin), name)
        : // No skill of a person has a dot in its name.
          join(root, shownAs.replaceAll(':', '.'));
      const prefix = folder === '' ? '' : `${folder}/`;
      const variables = { ...pluginVariables(turn, format.kind, plugin), CLAUDE_SKILL_DIR: directory };
      return {
        ...{ shownAs, directory, description, whenToUse: '' },
        name: format.ofPlugin ? name : shownAs,
        instructions: withVariables(instructions, variables),
        // One at the root of its plugin has the whole plugin, which is where the variable says.
        files:
          prefix === ''
            ? []
            : files
                .filter(({ path }) => path.startsWith(prefix) && path !== `${prefix}SKILL.md`)
                .map((file) => ({ ...file, path: file.path.slice(prefix.length) })),
      };
    }),
  );
  return [...own, ...ofPlugins];
}

const describe = ({ description, whenToUse }: SkillPackage): string => {
  const text = whenToUse === '' ? description : `${description} ${whenToUse}`;
  if (text.length <= MAX_DESCRIPTION) return text;
  // Half a character would be no text in YAML.
  return `${text.slice(0, MAX_DESCRIPTION - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
};

/**
 * A `SKILL.md` with nothing in its front matter but the two fields that every harness knows. Others could
 * give rights or run something. Text in JSON is also text in YAML.
 */
export const skillMarkdown = (skill: SkillPackage, instructions = (text: string) => text): string =>
  [
    '---',
    `name: ${/^[a-z0-9-]+$/.test(skill.name) ? skill.name : JSON.stringify(skill.name)}`,
    `description: ${JSON.stringify(describe(skill))}`,
    '---',
    '',
    instructions(skill.instructions),
    '',
  ].join('\n');

/**
 * Puts the skills of a turn where the harness finds them, and takes away those that it had before. They are
 * written anew each time, so whatever an agent did to them is over with the next turn. The files cannot be
 * written, so that nobody does it by accident.
 */
export async function writeSkills(turn: TurnContext, format: SkillFormat): Promise<void> {
  const root = join(harnessHome(turn, format.kind), format.directory);
  const written = join(root, WRITTEN);
  for (const name of await writtenBefore(written)) await removeTree(join(root, name));
  await rm(written, { force: true });
  const skills = placedSkills(turn, format);
  if (skills.length === 0) return;
  await mkdir(root, { recursive: true, mode: 0o700 });
  // First, so that a turn that breaks off here leaves nothing behind that nobody knows of.
  const here = skills.filter(({ directory }) => dirname(directory) === root);
  await writeFile(written, JSON.stringify(here.map(({ directory }) => basename(directory))), { mode: 0o600 });
  for (const skill of skills) {
    const { directory } = skill;
    await removeTree(directory);
    const write = async (path: string, content: string | Uint8Array, mode: number) => {
      const target = join(directory, path);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, content, { mode });
    };
    await write('SKILL.md', skillMarkdown(skill, format.instructions), 0o444);
    for (const { path, executable, content } of skill.files) {
      await write(path, Buffer.from(content, 'base64'), executable ? 0o555 : 0o444);
    }
  }
}

async function writtenBefore(file: string): Promise<string[]> {
  try {
    const names: unknown = JSON.parse(await readFile(file, 'utf8'));
    // The agent can write here. A name never leads out of the directory.
    return Array.isArray(names)
      ? names.filter(
          (name): name is string =>
            typeof name === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,140}$/.test(name),
        )
      : [];
  } catch {
    return [];
  }
}

/** Tells which calls of a turn are about its skills. */
export class SkillReader {
  readonly #format: SkillFormat;
  readonly #skills: readonly { name: string; directory: string }[];
  /** All that may be read without a question. */
  readonly #folders: readonly string[];

  constructor(turn: TurnContext, format: SkillFormat) {
    this.#format = format;
    this.#skills = placedSkills(turn, format).map(({ shownAs, directory }) => ({ name: shownAs, directory }));
    this.#folders = [
      ...this.#skills.map(({ directory }) => directory),
      ...(turn.plugins ?? []).map(({ name }) => pluginRoot(turn, format.kind, name)),
    ];
  }

  /** The skill that a call opens: by name, or by a path in its folder. */
  skillOf(call: ToolCall): string | undefined {
    if (this.#skills.length === 0) return undefined;
    const named = this.#format.named?.(call);
    if (named !== undefined) return this.#skills.find(({ name }) => name === named)?.name;
    const text = JSON.stringify(call.args);
    return this.#skills.find(({ directory }) => {
      const at = text.indexOf(directory);
      // Not the start of a longer name.
      return at >= 0 && !/[A-Za-z0-9_.-]/.test(text[at + directory.length] ?? '');
    })?.name;
  }

  /**
   * Whether a call only reads files of the turn's skills and plugins. The person chose those for the session,
   * so nobody is asked again. Running one of them is another matter.
   */
  async onlyReadsSkills(call: ToolCall): Promise<boolean> {
    if (this.#folders.length === 0) return false;
    const paths = this.#format.reads(call);
    if (!paths || paths.length === 0) return false;
    try {
      const roots = await Promise.all(this.#folders.map((folder) => realpath(folder).catch(() => undefined)));
      for (const path of paths) {
        if (!isAbsolute(path)) return false;
        // A link in there could lead anywhere.
        const real = await realpath(path);
        if (!roots.some((one) => one !== undefined && (real === one || real.startsWith(one + sep))))
          return false;
      }
      return true;
    } catch {
      return false;
    }
  }
}
