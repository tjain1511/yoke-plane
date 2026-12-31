export interface Style {
  /** One of the 16 colours of a terminal, or a colour of its own as CSS. */
  color: number | string | null;
  background: number | string | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
}
export interface Piece extends Style {
  text: string;
}
const PLAIN: Style = {
  ...{ color: null, background: null },
  ...{ bold: false, dim: false, italic: false, underline: false },
};

/* eslint-disable no-control-regex -- Control characters are what this is about. */
/** A program that wanted colours wrote it. */
export const hasColours = (text: string): boolean => /\x1b\[[\d;:]*m/.test(text);
/** `m` sets the style. Everything else moves the cursor or names the window, which a text cannot show. */
const SEQUENCE =
  /\x1b\[([\d;:]*)m|\x1b\[[\d;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
/* eslint-enable no-control-regex */

const LEVELS = [0, 95, 135, 175, 215, 255];
const rgb = (...parts: number[]) => `rgb(${parts.join(' ')})`;
/** One of the 256 colours: the 16, a cube, and greys. */
function indexed(index: number): number | string | null {
  if (index < 16) return index;
  if (index > 255) return null;
  if (index >= 232) return rgb(...Array<number>(3).fill(8 + (index - 232) * 10));
  const cube = index - 16;
  return rgb(...[Math.floor(cube / 36), Math.floor(cube / 6) % 6, cube % 6].map((one) => LEVELS[one] ?? 0));
}

function apply(style: Style, codes: number[]): Style {
  let next = style;
  for (let at = 0; at < codes.length; at++) {
    const code = codes[at] ?? 0;
    if (code === 0) next = PLAIN;
    else if (code === 1) next = { ...next, bold: true };
    else if (code === 2) next = { ...next, dim: true };
    else if (code === 3) next = { ...next, italic: true };
    else if (code === 4) next = { ...next, underline: true };
    else if (code === 22) next = { ...next, bold: false, dim: false };
    else if (code === 23) next = { ...next, italic: false };
    else if (code === 24) next = { ...next, underline: false };
    else if (code === 38 || code === 48) {
      const isIndexed = codes[at + 1] === 5;
      const values = isIndexed ? codes.slice(at + 2, at + 3) : codes.slice(at + 2, at + 5);
      at += values.length + 1;
      const isWhole = values.length === (isIndexed ? 1 : 3) && values.every((one) => one <= 255);
      const colour = !isWhole ? null : isIndexed ? indexed(values[0] ?? 0) : rgb(...values);
      next = { ...next, [code === 38 ? 'color' : 'background']: colour };
    } else if (code === 39) next = { ...next, color: null };
    else if (code === 49) next = { ...next, background: null };
    else if (code >= 30 && code <= 37) next = { ...next, color: code - 30 };
    else if (code >= 90 && code <= 97) next = { ...next, color: code - 82 };
    else if (code >= 40 && code <= 47) next = { ...next, background: code - 40 };
    else if (code >= 100 && code <= 107) next = { ...next, background: code - 92 };
  }
  return next;
}

/** The lines of what a program wrote to a terminal, in pieces of one style each. */
export function readColours(text: string): Piece[][] {
  const lines: Piece[][] = [[]];
  let style = PLAIN;
  const write = (part: string) => {
    part.split('\n').forEach((line, index) => {
      if (index > 0) lines.push([]);
      // A progress bar writes over its line again and again. The last one counts.
      const last = line.replace(/\r+$/, '').split('\r');
      const shown = last.at(-1) ?? '';
      if (last.length > 1) lines[lines.length - 1] = [];
      if (shown !== '') lines.at(-1)?.push({ ...style, text: shown });
    });
  };
  let from = 0;
  for (const match of text.matchAll(SEQUENCE)) {
    write(text.slice(from, match.index));
    from = match.index + match[0].length;
    if (match[1] !== undefined) style = apply(style, match[1].split(/[;:]/).map(Number));
  }
  write(text.slice(from));
  return lines;
}
