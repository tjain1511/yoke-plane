import { closeSync, openSync, readSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { KNOWN_TOOLS } from './connectors.ts';
import type { ToolResult } from '../cli/turn-output.ts';

/** Where the CLI keeps the records of its conversations. Relative to its home. */
export const BRAIN = '.gemini/antigravity-cli/brain';
const SAVED =
  /^(?:The output was large and was saved to: )?file:\/\/(\/.+\/\.system_generated\/steps\/\d+\/output\.txt)\s*$/;
const SAVED_BYTES = 256 * 1024;

const COMMAND = new RegExp(
  '^(?:Duration: .*\\n)?' +
    '(?:Command exited with code (-?\\d+)\\.|Command was terminated by signal or canceled\\.)\\n\\n' +
    '(?:Command output:\\n|No output from the command\\.)',
);

/** Without the CLI's own words around the output of a command. It ran in a terminal, whose line ends it has. */
export function commandResult(
  text: string,
  code: number | null = null,
): { result: ToolResult; exitCode: number | null } {
  const lines = text.replaceAll('\r\n', '\n');
  const [words, said] = COMMAND.exec(lines) ?? [];
  const exitCode = code ?? (said === undefined ? null : Number(said));
  const output = words === undefined ? lines : lines.slice(words.length);
  if (exitCode === null || exitCode === 0) return { result: { ok: true, text: output }, exitCode };
  const reason = exitCode < 0 ? 'the command was ended' : `exit code ${String(exitCode)}`;
  return { result: { ok: false, error: output === '' ? reason : `${reason}\n${output}` }, exitCode };
}

/** The CLI writes a long result to a file and only names that. This is what is in it, or the text as it was. */
export function savedResult(text: string, home: string): string {
  const path = normalize(SAVED.exec(text)?.[1] ?? '');
  if (!path.startsWith(join(home, BRAIN, '/'))) return text;
  let file: number | undefined;
  try {
    file = openSync(path, 'r');
    const buffer = Buffer.alloc(SAVED_BYTES);
    const length = readSync(file, buffer, 0, SAVED_BYTES, 0);
    return buffer.toString('utf8', 0, length) + (length === SAVED_BYTES ? '\n…' : '');
  } catch {
    return text;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

/** Whether a call only reads how a connector is used, or a long result: both are the CLI's own files. */
export function readsOwnFile(tool: string, args: Record<string, unknown>, home: string): boolean {
  const path = normalize(textArg(args, 'Path') ?? '');
  const [, inBrain] = path.split(join(home, BRAIN, '/'));
  return (
    tool === 'read_file' &&
    (path.startsWith(join(home, KNOWN_TOOLS, '/')) ||
      (path.startsWith(join(home, BRAIN, '/')) &&
        /^[\w-]+\/\.system_generated\/steps\/\d+\/output\.txt$/.test(inBrain ?? '')))
  );
}

export const textArg = (args: Record<string, unknown>, name: string): string | undefined => {
  const value = args[name];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
};
