import { describe, expect, it } from 'vitest';
import { apply, indent, outdent, type Selected, wrap } from './edits.ts';
import { isInFence, type Token, tokensOf } from './tokens.ts';

const textOf = (token: Token): string => ('text' in token ? token.text : token.children.map(textOf).join(''));
/** What is styled, as kind and text. */
const styled = (text: string) =>
  tokensOf(text).flatMap((token) => ('text' in token ? [] : [[token.kind, textOf(token)]]));

describe('what is styled while somebody types', () => {
  it.each<[string, string[][]]>([
    ['run `npm test` now', [['code', '`npm test`']]],
    [
      '``a ` b`` and `c`',
      [
        ['code', '``a ` b``'],
        ['code', '`c`'],
      ],
    ],
    [
      '**bold**, __bold__, *it* and _it_',
      [
        ['strong', '**bold**'],
        ['strong', '__bold__'],
        ['emphasis', '*it*'],
        ['emphasis', '_it_'],
      ],
    ],
    ['`**not bold**`', [['code', '`**not bold**`']]],
    // Names, sums and marks that are still alone are only text.
    ['snake_case_name, 2 * 3 * 4, ** a ** and `open', []],
    [String.raw`\`no code\` and \*no\*`, []],
    ['`one\ntwo`', []],
    [
      'a\n```js\nconst a = `b`;\n```\nc `d`',
      [
        ['fence', '```js\nconst a = `b`;\n```\n'],
        ['code', '`d`'],
      ],
    ],
    ['~~~\n```\n~~~', [['fence', '~~~\n```\n~~~']]],
    ['````\n```\n````', [['fence', '````\n```\n````']]],
    ['```\nstill open', [['fence', '```\nstill open']]],
    ['```one line```', [['code', '```one line```']]],
  ])('%j', (text, expected) => {
    expect(styled(text)).toEqual(expected);
  });

  it('never loses or adds a character', () => {
    const texts = [
      '',
      '\n',
      'a\n\n```\n\n```\n\n',
      '**`a`_b_**\n',
      '```',
      '```\n```\n```',
      '`'.repeat(7),
      '_*_*',
    ];
    for (const text of texts) expect(tokensOf(text).map(textOf).join('')).toBe(text);
    const long = '`a` '.repeat(10_000);
    expect(tokensOf(long)).toEqual([{ kind: 'text', text: long }]);
  });
});

describe('a place in the text', () => {
  /** `|` is where the caret is. */
  it.each([
    ['|```\na\n```', false],
    ['```|', true],
    ['```js|', true],
    ['```\na|\nb\n```', true],
    ['```\na\n```|', false],
    ['```\na\n```\nb|', false],
    ['```a```|', false],
    ['a `b|`', false],
  ])('%j is in a block: %s', (text, expected) => {
    expect(isInFence(text.replace('|', ''), text.indexOf('|'))).toBe(expected);
  });
});

/** `[` and `]` are around what is selected, and are the same place for a caret. */
function select(text: string): Selected {
  const start = text.indexOf('[');
  return { value: text.replace(/[[\]]/g, ''), start, end: text.indexOf(']') - 1 };
}
function after(selected: Selected, edit: Parameters<typeof apply>[1] | null): string | null {
  if (!edit) return null;
  const field = document.createElement('textarea');
  document.body.append(field);
  field.value = selected.value;
  apply(field, edit);
  field.remove();
  const { value, selectionStart: start, selectionEnd: end } = field;
  return `${value.slice(0, start)}[${value.slice(start, end)}]${value.slice(end)}`;
}

describe('a change by a key', () => {
  it('puts marks around the selection, and takes them away again', () => {
    const selected = select('a [b] c');
    expect(after(selected, wrap(selected, '**', { toggles: true }))).toBe('a **[b]** c');
    const marked = select('a **[b]** c');
    expect(after(marked, wrap(marked, '**', { toggles: true }))).toBe('a [b] c');
    // Another backtick makes the code span longer.
    const code = select('`[b]`');
    expect(after(code, wrap(code, '`'))).toBe('``[b]``');
  });

  it('moves lines', () => {
    const caret = select('a\nb[]');
    expect(after(caret, indent(caret))).toBe('a\nb  []');
    const lines = select('x\n[a\n\nb]\ny');
    expect(after(lines, indent(lines))).toBe('x\n[  a\n\n  b]\ny');
    const indented = select('[    a\n b\n]c');
    expect(after(indented, outdent(indented))).toBe('[  a\nb]\nc');
    const inside = select('  a[]');
    expect(after(inside, outdent(inside))).toBe('a[]');
    const nothing = select('[]a');
    expect(outdent(nothing)).toBeNull();
  });
});
