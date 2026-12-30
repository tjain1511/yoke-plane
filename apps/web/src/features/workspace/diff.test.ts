import { describe, expect, it } from 'vitest';
import { parseDiff, sideBySide } from './diff.ts';

const TEXT = [
  'diff --git a/a.ts b/a.ts',
  '--- a/a.ts',
  '+++ b/a.ts',
  '@@ -10,4 +10,5 @@ function sum() {',
  ' const a = 1;',
  '-const b = 2;',
  '--- not a header',
  '+const b = 3;',
  '+const c = 4;',
  '+const d = 5;',
  ' return a;',
  '@@ -30 +32 @@',
  '-old',
  '\\ No newline at end of file',
  '+new',
  '\\ No newline at end of file',
  '',
].join('\n');

describe('a diff', () => {
  it('knows the number of every line and what is left out', () => {
    const [first, second, ...rest] = parseDiff(TEXT);
    expect(rest).toEqual([]);
    expect(first).toMatchObject({ title: 'function sum() {', skipped: 9 });
    expect(first?.lines.map(({ before, after, text }) => [before, after, text])).toEqual([
      [10, 10, 'const a = 1;'],
      [11, null, 'const b = 2;'],
      [12, null, '-- not a header'],
      [null, 11, 'const b = 3;'],
      [null, 12, 'const c = 4;'],
      [null, 13, 'const d = 5;'],
      [13, 14, 'return a;'],
    ]);
    expect(second).toMatchObject({
      skipped: 16,
      lines: [
        { text: 'old', before: 30 },
        { text: 'new', after: 32 },
      ],
    });
  });

  it('puts what was replaced beside its replacement', () => {
    const [first] = parseDiff(TEXT);
    expect(sideBySide(first?.lines ?? []).map(({ before, after }) => [before?.text, after?.text])).toEqual([
      ['const a = 1;', 'const a = 1;'],
      ['const b = 2;', 'const b = 3;'],
      ['-- not a header', 'const c = 4;'],
      [undefined, 'const d = 5;'],
      ['return a;', 'return a;'],
    ]);
  });

  it('reads a new file, and nothing from an empty text', () => {
    const [hunk] = parseDiff('@@ -0,0 +1,2 @@\n+one\n+\n');
    expect(hunk).toMatchObject({
      skipped: 0,
      lines: [
        { after: 1, text: 'one' },
        { after: 2, text: '' },
      ],
    });
    expect(parseDiff('')).toEqual([]);
  });
});
