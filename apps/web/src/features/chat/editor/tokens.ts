/**
 * What the message box styles while somebody types. Only styling: the text stays as it was typed, and
 * `markdown.tsx` decides what the message looks like once it is sent. The pieces together always are the text.
 */
export type Token =
  | { kind: 'text' | 'mark'; text: string }
  | { kind: 'code' | 'fence' | 'strong' | 'emphasis'; children: readonly Token[] };

interface Fence {
  start: number;
  /** Where the line of the closing fence starts, or null as long as there is none. */
  close: number | null;
  /** Behind the line break of the closing fence. */
  end: number;
}

const OPENS = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/;

/** The fenced blocks of a text, as CommonMark finds them outside of lists and quotes. */
export function fencesIn(text: string): Fence[] {
  const fences: Fence[] = [];
  let open: { start: number; mark: string } | null = null;
  let at = 0;
  while (at <= text.length) {
    const lineEnd = text.indexOf('\n', at);
    const next = lineEnd === -1 ? text.length + 1 : lineEnd + 1;
    const line = text.slice(at, next - 1);
    if (open === null) {
      const [, ticks, tildes] = OPENS.exec(line) ?? [];
      const mark = ticks ?? tildes;
      if (mark !== undefined) open = { start: at, mark };
    } else {
      const trimmed = line.trim();
      const isClose =
        trimmed.length >= open.mark.length &&
        trimmed === (open.mark[0] ?? '').repeat(trimmed.length) &&
        /^ {0,3}\S/.test(line);
      if (isClose) {
        fences.push({ start: open.start, close: at, end: Math.min(next, text.length) });
        open = null;
      }
    }
    at = next;
  }
  if (open !== null) fences.push({ start: open.start, close: null, end: text.length });
  return fences;
}

/** Whether a line break typed here belongs to code, and does not send the message. */
export const isInFence = (text: string, at: number): boolean =>
  fencesIn(text).some(({ start, close }) => at > start && at <= (close ?? text.length));

/**
 * Code first, because nothing in it is a mark. Within a line only: a mark that is still alone must not
 * change the look of the paragraphs below it.
 */
const INLINE = new RegExp(
  [
    /\\[\\`*_]/,
    /(?<ticks>(?<!`)`+(?!`))(?<code>[^\n]*?[^\n`])\k<ticks>(?!`)/,
    /(?<strong>\*\*|(?<!\w)__)(?=\S)(?<bold>[^\n]*?[^\s\\])\k<strong>(?!\k<strong>)/,
    /(?<emphasis>(?<![\w*])\*(?!\*)|(?<![\w_])_(?!_))(?=\S)(?<italic>[^\n]*?[^\s\\*_])\k<emphasis>(?![\w*_])/,
  ]
    .map(({ source }) => source)
    .join('|'),
  'g',
);

function inline(text: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    const { ticks, code, strong, bold, emphasis, italic } = match.groups ?? {};
    const mark = ticks ?? strong ?? emphasis;
    // An escaped character is only a character.
    if (mark === undefined) continue;
    if (match.index > at) tokens.push({ kind: 'text', text: text.slice(at, match.index) });
    const marked = (children: readonly Token[]): readonly Token[] => [
      { kind: 'mark', text: mark },
      ...children,
      { kind: 'mark', text: mark },
    ];
    if (code !== undefined) tokens.push({ kind: 'code', children: marked([{ kind: 'text', text: code }]) });
    else if (bold !== undefined) tokens.push({ kind: 'strong', children: marked(inline(bold)) });
    else tokens.push({ kind: 'emphasis', children: marked(inline(italic ?? '')) });
    at = match.index + match[0].length;
  }
  if (at < text.length) tokens.push({ kind: 'text', text: text.slice(at) });
  return tokens;
}

function fenced(text: string, { start, close, end }: Fence): Token {
  const firstLine = text.indexOf('\n', start);
  const body = firstLine === -1 || firstLine >= end ? end : firstLine + 1;
  const parts: Token[] = [
    { kind: 'mark', text: text.slice(start, body) },
    { kind: 'text', text: text.slice(body, close ?? end) },
    { kind: 'mark', text: close === null ? '' : text.slice(close, end) },
  ];
  return { kind: 'fence', children: parts.filter((part) => !('text' in part) || part.text !== '') };
}

/** Longer texts were pasted, and styling them at every key would be felt. */
const STYLED_LENGTH = 20_000;

export function tokensOf(text: string): readonly Token[] {
  if (text === '') return [];
  if (text.length > STYLED_LENGTH) return [{ kind: 'text', text }];
  const tokens: Token[] = [];
  let at = 0;
  for (const fence of fencesIn(text)) {
    tokens.push(...inline(text.slice(at, fence.start)), fenced(text, fence));
    at = fence.end;
  }
  return [...tokens, ...inline(text.slice(at))];
}
