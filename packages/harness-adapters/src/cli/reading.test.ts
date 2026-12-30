import { describe, expect, it } from 'vitest';
import { onlyReads, shownCommand, unwrapShell } from './reading.ts';

describe('onlyReads', () => {
  it.each([
    'ls -la',
    'cat a.txt | head -5 && wc -l b.txt; pwd',
    `grep -rn "foo|bar; baz" src | sort_of`.replace(' | sort_of', ''),
    "grep 'a > b' x.txt 2>/dev/null",
    'cat *.md 2>&1 | tail -3',
    "find . -name '*.ts' -not -path './node_modules/*'",
    'rg --files',
    'git status',
    'git diff HEAD~1 -- src/index.ts',
    'git log --oneline || true',
  ])('%s', (line) => {
    expect(onlyReads(line)).toBe(true);
  });

  it.each([
    '',
    'touch made',
    'cat a > b',
    'cat a >b',
    'cat a 2>errors',
    'cat $(touch made)',
    'cat `touch made`',
    'cat "$(touch made)"',
    'cat <(touch made)',
    'cat a & touch made',
    'ls\ntouch made',
    'ls && touch made',
    'ls | xargs rm',
    'ls | | cat',
    'PATH=. cat a',
    './cat a',
    "'cat' a",
    'cat a\\ b',
    'cat "unclosed',
    'find . -delete',
    'find . "-exec" rm {} +',
    'find *',
    'rg --pre ./x foo',
    'sed -i s/a/b/ x',
    'git',
    'git push',
    'git -c core.pager=x log',
    'git diff --output=made',
    'git diff --ext-diff',
    'git show *',
    'tree -o made',
    'env touch made',
    'sort -o made a',
  ])('not %j', (line) => {
    expect(onlyReads(line)).toBe(false);
  });
});

it('finds the command that Codex wraps in a shell, or nothing it is sure about', () => {
  expect(unwrapShell("/bin/bash -lc 'cat a.txt'")).toBe('cat a.txt');
  expect(unwrapShell('bash -lc "grep \'x\' a"')).toBe("grep 'x' a");
  expect(unwrapShell('/bin/sh -c ls')).toBe('ls');
  expect(unwrapShell('ls -la')).toBe('ls -la');
  expect(unwrapShell('bash -lc "echo $(id)"')).toBeUndefined();
  expect(unwrapShell("bash -lc 'a' 'b'")).toBeUndefined();
});

it.each([
  ["/bin/sh -lc 'pnpm test'", 'pnpm test'],
  ['/bin/bash -lc ls', 'ls'],
  [`/bin/sh -lc 'echo '"'"'a b'"'"' | wc'`, "echo 'a b' | wc"],
  ['/bin/bash -lc "echo \\"\\$HOME\\" \'x\'"', `echo "$HOME" 'x'`],
  ["/bin/sh -lc 'one\ntwo'", 'one\ntwo'],
  // As Codex 0.179.0 wrote them on a machine.
  [String.raw`/bin/sh -lc "echo \"it's "'$HOME" | wc -c'`, `echo "it's $HOME" | wc -c`],
  [String.raw`/bin/sh -lc "printf '%s\\n' 'a \"b\" c'"`, String.raw`printf '%s\n' 'a "b" c'`],
  // Not one word, or not known before it runs: as it is.
  ["/bin/sh -lc 'ls' extra", "/bin/sh -lc 'ls' extra"],
  ['/bin/sh -lc "echo $HOME"', '/bin/sh -lc "echo $HOME"'],
  ["/bin/sh -lc 'open", "/bin/sh -lc 'open"],
  ['ls -la', 'ls -la'],
])('shows people %s as %s', (line, shown) => {
  expect(shownCommand(line)).toBe(shown);
});
