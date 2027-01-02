import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fc, runs } from '@yoke/contracts/testing';
import { afterAll, expect, it } from 'vitest';
import { type Entry, environmentFile, quote } from './environment-file.ts';

const directory = mkdtempSync(join(tmpdir(), 'yoke-values-'));
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** The image of the tests has them apart, because its own shell is a simpler one. */
const shells = ['sh', 'bash', 'zsh'].flatMap((name) => {
  const found = ['/opt/yoke/shells', '/bin', '/usr/bin'].map((path) => join(path, name)).find(existsSync);
  return found === undefined ? [] : [found];
});

const NAMES = ['V_ONE', 'V_TWO', 'V_THREE', 'V_FOUR'];
/** Anything but NUL, which no variable can have. */
const value = fc
  .array(
    fc.oneof(
      fc.constantFrom(
        "'",
        '"',
        '`',
        '$',
        '\\',
        '\n',
        '\r',
        '$(echo no)',
        '${HOME}',
        '!!',
        '*',
        '~',
        ' ',
        "'\\''",
        '%s',
      ),
      fc.string({ unit: 'binary', maxLength: 5 }).map((text) => text.replaceAll('\0', '')),
    ),
    { maxLength: 6 },
  )
  .map((parts) => parts.join(''));
const values = fc.dictionary(fc.constantFrom(...NAMES), value);

/** What the variables are in a shell after these lines. */
function inShell(shell: string, lines: readonly string[]): Record<string, string> {
  const script = join(directory, 'script');
  const print = NAMES.map(
    (name) => `if [ -n "\${${name}+x}" ]; then printf '%s\\0%s\\0' ${name} "$${name}"; fi`,
  );
  writeFileSync(script, [...lines, ...print].join('\n'));
  const parts = execFileSync(shell, [script], { env: {}, encoding: 'utf8' }).split('\0');
  return Object.fromEntries(
    parts.slice(0, -1).flatMap((name, at) => (at % 2 === 0 ? [[name, parts[at + 1] ?? '']] : [])),
  );
}

it('there are three shells to ask', () => {
  expect(shells).toHaveLength(3);
});

it.each(shells)(
  '%s has exactly the values, new or open since before, and keeps what somebody set',
  (shell) => {
    const load = (revision: number, entries: readonly Entry[]) => {
      const file = join(directory, String(revision));
      writeFileSync(
        file,
        environmentFile(revision, entries, { since: 1, lines: ['Synthetic: it\'s "here"'] }),
      );
      return `. ${quote(file)}`;
    };
    fc.assert(
      fc.property(values, values, fc.constantFrom(...NAMES), value, (before, after, name, byHand) => {
        const first = load(
          1,
          Object.entries(before).map(([name, value]) => ({ name, value, since: 1 })),
        );
        const second = load(
          2,
          [...new Set([...Object.keys(before), ...Object.keys(after)])].map((name) => ({
            ...{ name, value: after[name], since: before[name] === after[name] ? 1 : 2 },
          })),
        );
        expect(inShell(shell, [second])).toEqual(after);
        expect(inShell(shell, [first, first, second, second])).toEqual(after);
        const own = [first, `export ${name}=${quote(byHand)}`, second];
        const stays = before[name] === after[name];
        expect(inShell(shell, own)).toEqual(stays ? { ...after, [name]: byHand } : after);
      }),
      runs(0.3),
    );
  },
);
