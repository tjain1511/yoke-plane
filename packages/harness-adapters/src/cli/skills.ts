import { chmod, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, sep } from 'node:path';
import type { SkillPackage } from '@yoke/contracts';
import type { TurnContext } from '../adapter.ts';
import { harnessHome } from './home.ts';
import type { ToolCall } from './turn-output.ts';

/** How one harness has its skills. Everything else about them is the same for all (ADR 0041). */
export interface SkillFormat {
  kind: string;
  /** Where it looks for the skills of its user, from its HOME. Never in the repository. */
  directory: string;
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

const describe = ({ description, whenToUse }: SkillPackage): string => {
  const text = whenToUse === '' ? description : `${description} ${whenToUse}`;
  return text.length <= MAX_DESCRIPTION ? text : `${text.slice(0, MAX_DESCRIPTION - 1)}…`;
};

/**
 * A `SKILL.md` with nothing in its front matter but the two fields that every harness knows. Others could
 * give rights or run something. Text in JSON is also text in YAML.
 */
export const skillMarkdown = (skill: SkillPackage, instructions = (text: string) => text): string =>
  [
    '---',
    `name: ${skill.name}`,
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
  for (const name of await writtenBefore(written)) await removeSkill(join(root, name));
  await rm(written, { force: true });
  const { skills = [] } = turn;
  if (skills.length === 0) return;
  await mkdir(root, { recursive: true, mode: 0o700 });
  // First, so that a turn that breaks off here leaves nothing behind that nobody knows of.
  await writeFile(written, JSON.stringify(skills.map(({ name }) => name)), { mode: 0o600 });
  for (const skill of skills) {
    const directory = join(root, skill.name);
    await removeSkill(directory);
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
      ? names.filter((name): name is string => typeof name === 'string' && /^[a-z0-9-]{1,64}$/.test(name))
      : [];
  } catch {
    return [];
  }
}

/** Also when the agent made its directories read-only, from which nothing can be deleted. */
async function removeSkill(directory: string): Promise<void> {
  const open = async (path: string): Promise<void> => {
    await chmod(path, 0o700);
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isDirectory()) await open(join(path, entry.name));
    }
  };
  await open(directory).catch(() => undefined);
  await rm(directory, { recursive: true, force: true });
}

/** Tells which calls of a turn are about its skills. */
export class SkillReader {
  readonly #format: SkillFormat;
  readonly #root: string;
  readonly #names: readonly string[];

  constructor(turn: TurnContext, format: SkillFormat) {
    this.#format = format;
    this.#root = join(harnessHome(turn, format.kind), format.directory);
    this.#names = (turn.skills ?? []).map(({ name }) => name);
  }

  /** The skill that a call opens: by name, or by a path in its folder. */
  skillOf(call: ToolCall): string | undefined {
    if (this.#names.length === 0) return undefined;
    const named = this.#format.named?.(call);
    if (named !== undefined) return this.#names.find((name) => name === named);
    const text = JSON.stringify(call.args);
    return this.#names.find((name) => {
      const at = text.indexOf(join(this.#root, name));
      // Not the start of a longer name.
      return at >= 0 && !/[a-z0-9-]/.test(text[at + this.#root.length + 1 + name.length] ?? '');
    });
  }

  /**
   * Whether a call only reads files of the turn's skills. The person chose those for the session, so nobody
   * is asked again. Running one of them is another matter.
   */
  async onlyReadsSkills(call: ToolCall): Promise<boolean> {
    if (this.#names.length === 0) return false;
    const paths = this.#format.reads(call);
    if (!paths || paths.length === 0) return false;
    try {
      const root = await realpath(this.#root);
      const roots = this.#names.map((name) => join(root, name));
      for (const path of paths) {
        if (!isAbsolute(path)) return false;
        // A link in there could lead anywhere.
        const real = await realpath(path);
        if (!roots.some((one) => real === one || real.startsWith(one + sep))) return false;
      }
      return true;
    } catch {
      return false;
    }
  }
}
