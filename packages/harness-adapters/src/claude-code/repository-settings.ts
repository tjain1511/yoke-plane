import { join } from 'node:path';
import { z } from 'zod';
import { readObject } from '../cli/machine-servers.ts';
import { kindOf, type Unwanted } from '../cli/set-aside.ts';

/**
 * Claude Code takes settings from files of the repository. They can set its environment, and with it the
 * address that gets the login, run commands and allow tools, all without a question. So it does not read them
 * during a turn. What is listed here is passed on, and nothing else: a key of a later version is not in it.
 */
const FILES = ['.claude/settings.json', '.claude/settings.local.json'];
const MAX_FILE = 1024 * 1024;

/** A rule as the CLI has it. Another text could make it refuse all settings, also ours. */
const Rule = z
  .string()
  .max(500)
  .regex(/^(?:Bash|Read|Edit|Write|NotebookEdit|WebFetch|WebSearch|mcp__[\w-]+)(?:\([^()\p{Cc}]+\))?$/u);
const listOf = <T extends z.ZodType<string>>(item: T) =>
  z
    .array(z.unknown())
    .transform((all) => all.flatMap((one) => item.safeParse(one).data ?? []).slice(0, 200))
    .optional()
    .catch(undefined);
const words = z.string().max(2_000).optional().catch(undefined);
const flag = z.boolean().optional().catch(undefined);

const Passed = z.object({
  /** Only what makes them narrower. */
  permissions: z
    .object({ deny: listOf(Rule), ask: listOf(Rule) })
    .optional()
    .catch(undefined),
  attribution: z.object({ commit: words, pr: words }).optional().catch(undefined),
  includeCoAuthoredBy: flag,
  includeGitInstructions: flag,
  language: words,
  outputStyle: words,
  claudeMdExcludes: listOf(z.string().max(500)),
});
export type RepositorySettings = z.infer<typeof Passed>;

/** What is passed on of both files. The second is the one of the person, and wins. */
export function passedOn(files: readonly unknown[]): RepositorySettings {
  const all = files.flatMap((file) => Passed.safeParse(file).data ?? []);
  const rules = (effect: 'deny' | 'ask') => {
    const both = [...new Set(all.flatMap((one) => one.permissions?.[effect] ?? []))];
    return both.length > 0 ? { [effect]: both } : {};
  };
  const permissions = { ...rules('deny'), ...rules('ask') };
  return defined({
    ...(Object.assign({}, ...all.map(defined)) as RepositorySettings),
    permissions: Object.keys(permissions).length > 0 ? permissions : undefined,
  });
}
/** Without what is not there, also further down. */
const defined = (one: RepositorySettings) => JSON.parse(JSON.stringify(one)) as RepositorySettings;

export const SETTINGS_FILES: Unwanted<RepositorySettings> = {
  kind: 'claude-code',
  files: FILES,
  find: async (directory) => {
    const kinds = await Promise.all(FILES.map((file) => kindOf(join(directory, file))));
    return FILES.filter((_, index) => kinds[index] !== undefined);
  },
  // The CLI reads only those of the directory that it runs in.
  learn: async ([directory = '']) =>
    passedOn(await Promise.all(FILES.map((file) => readObject(join(directory, file), MAX_FILE)))),
};
