/** One change of a text, and what is selected after it. */
export interface Edit {
  from: number;
  to: number;
  insert: string;
  selection: readonly [number, number];
}

export interface Selected {
  value: string;
  start: number;
  end: number;
}

const INDENT = '  ';

/** Puts a mark around what is selected. With `toggles`, takes it away where it is already. */
export function wrap({ value, start, end }: Selected, mark: string, { toggles = false } = {}): Edit {
  const selected = value.slice(start, end);
  const size = mark.length;
  const isMarked =
    value.slice(Math.max(0, start - size), start) === mark && value.slice(end, end + size) === mark;
  if (toggles && isMarked) {
    return {
      ...{ from: start - size, to: end + size, insert: selected },
      selection: [start - size, end - size],
    };
  }
  return {
    ...{ from: start, to: end, insert: `${mark}${selected}${mark}` },
    selection: [start + size, end + size],
  };
}

/** Moves the selected lines to the right, or only what follows when nothing is selected. */
export function indent({ value, start, end }: Selected): Edit {
  if (!value.slice(start, end).includes('\n')) {
    const at = start + INDENT.length;
    return { from: start, to: end, insert: INDENT, selection: [at, at] };
  }
  const { from, to, lines } = linesOf({ value, start, end });
  const insert = lines.map((line) => (line === '' ? line : INDENT + line)).join('\n');
  return { from, to, insert, selection: [from, from + insert.length] };
}

/** Moves the selected lines to the left. Null when none of them can. */
export function outdent({ value, start, end }: Selected): Edit | null {
  const { from, to, lines } = linesOf({ value, start, end });
  const moved = lines.map((line) => line.replace(/^(?: {1,2}|\t)/, ''));
  const insert = moved.join('\n');
  if (insert === value.slice(from, to)) return null;
  const inFirst = (lines[0]?.length ?? 0) - (moved[0]?.length ?? 0);
  const selection =
    start === end
      ? ([Math.max(from, start - inFirst), Math.max(from, start - inFirst)] as const)
      : ([from, from + insert.length] as const);
  return { from, to, insert, selection };
}

function linesOf({ value, start, end }: Selected) {
  const from = start === 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
  // A selection that ends at the start of a line does not mean that line.
  const last = end > start && value[end - 1] === '\n' ? end - 1 : end;
  const lineEnd = value.indexOf('\n', last);
  const to = lineEnd === -1 ? value.length : lineEnd;
  return { from, to, lines: value.slice(from, to).split('\n') };
}

/**
 * Changes the field as if the person had typed it, so that undo takes it back like everything else.
 */
export function apply(field: HTMLTextAreaElement, { from, to, insert, selection }: Edit) {
  field.setSelectionRange(from, to);
  if (!typed(insert)) {
    field.setRangeText(insert, from, to, 'end');
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: insert }));
  }
  field.setSelectionRange(...selection);
}

function typed(text: string): boolean {
  // Deprecated without a successor: only this puts a change into the browser's own undo history.
  const { execCommand } = document as {
    execCommand?: (command: string, ui: boolean, text: string) => boolean;
  };
  if (execCommand === undefined) return false;
  return execCommand.call(document, text === '' ? 'delete' : 'insertText', false, text);
}
