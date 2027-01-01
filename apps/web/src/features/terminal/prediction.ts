/**
 * Predictive echo for a shell that is far away, after Mosh and the type-ahead of VS Code: what a key will
 * most likely do is shown at once, and compared with the real screen when the answer of the shell comes.
 *
 * Nothing here draws or writes. The emulator holds only what the shell said, always; a prediction is a
 * layer above it, so taking one back means not to draw it any more. The clock is an argument.
 *
 * What was typed waits in a queue. The screen that results from the first one, two, … of them is known, so
 * the screen that really comes says how far the shell is. Keys whose effect nobody can know here, such as
 * Enter or Tab, are barriers: what comes after one gets a place only when its answer is there.
 *
 * After a barrier it is not known either whether what is typed will be seen: it may be a password. So it is
 * shown only after the shell echoed one key of this line, or when the line starts with a prompt that echoed
 * before.
 */

/** The line of the screen that has the cursor, as the emulator has it now. */
export interface ScreenView {
  cols: number;
  /** Counted from the start of what the emulator remembers. */
  line: number;
  column: number;
  /** One entry for each column: a blank for an empty cell, nothing for the second half of a wide one. */
  cells: readonly string[];
  /** False when a program has the screen for itself: another screen, a hidden cursor, the mouse. */
  plain: boolean;
}

/** `auto`: only when the way to the machine and back is long enough to notice. */
export type PredictionMode = 'auto' | 'on' | 'off';

/** What to draw above the emulator. */
export interface Prediction {
  line: number;
  cells: { column: number; text: string }[];
  /** Where the cursor will be. */
  column: number;
  /** The answer takes long enough to see that these are ahead of it, so they look different. */
  tentative: boolean;
}

type Edit = { kind: 'char'; char: string; at: number } | { kind: 'erase' | 'left' | 'right'; at: number };
interface Barrier {
  kind: 'barrier';
  at: number;
  /** Ends the line, so another one follows with a prompt of its own. */
  enter: boolean;
  line: number;
  /** The line up to the cursor once everything before it is there. Null when that has no place yet. */
  before: string | null;
}

interface Row {
  line: number;
  column: number;
  cells: readonly string[];
}

/** Below the first, an echo feels immediate. Two numbers, so that it does not go on and off. */
const NOTICEABLE_MS = { on: 20, off: 12 };
/** Nearer than this, a predicted key that changes its look with the answer only flickers. */
const TENTATIVE_MS = 100;
/** An answer cannot be there earlier than this part of the fastest one. */
const EARLIEST = 0.6;
/** The answer may arrive in pieces. That long a screen may look wrong. */
const PIECES_MS = 80;
const REMEMBERED_PROMPTS = 16;
/** Gaps this wide separate what is typed from what stands at the right edge, such as a clock. */
const GAP = 4;

/** One column wide everywhere, and drawn by itself. */
const PLAIN_CHARACTER = /^[\x20-\x7e\u00a1-\u00ac\u00ae-\u02ff\u0370-\u0373\u0386-\u052f]$/;
/** What the emulator answers by itself. Nobody typed it. */
// eslint-disable-next-line no-control-regex
const REPLY = /^(?:\x1b\[[?>]?[\d;]*[Rcny]|\x1b\[[IO]|\x1b[\]P][^]*)$/;
/** Lines that may ask for a password one time and echo the other time, so each has to show it anew. */
const MAY_BE_QUESTION = /[:?]\s*$|^\s*>?\s*$/;

/** How prompts of shells end. They hold the directory, so after `cd` the rest is another one. */
const PROMPT_END = /(?:[$#%❯➜»]|>>>)\s*$/;
const endOf = (prompt: string): string | undefined => PROMPT_END.exec(prompt)?.[0];

const LEFT = ['\x1b[D', '\x1bOD'];
const RIGHT = ['\x1b[C', '\x1bOC'];

const before = ({ cells, column }: Row): string => cells.slice(0, column).join('');
const isBlank = (cell: string | undefined) => cell === undefined || cell.trim() === '';

/** Where the text that goes on after the cursor ends. */
function endOfText({ cells, column }: Row): number {
  let end = column;
  for (let at = column, gap = 0; at < cells.length && gap < GAP; at++) {
    gap = isBlank(cells[at]) ? gap + 1 : 0;
    if (gap === 0) end = at + 1;
  }
  return end;
}

/** What a line editor makes of it. `inserts`: text after the cursor is typed text, and moves along. */
function apply(row: Row, edit: Edit, inserts: boolean): Row {
  const { line, column } = row;
  if (edit.kind === 'left') return { ...row, column: column - 1 };
  if (edit.kind === 'right') return { ...row, column: column + 1 };
  const end = endOfText(row);
  const cells = [...row.cells];
  if (edit.kind === 'char') {
    if (inserts && end > column) cells.splice(end, 1);
    cells.splice(column, inserts && end > column ? 0 : 1, edit.char);
    return { line, column: column + 1, cells };
  }
  cells.splice(column - 1, 1);
  cells.splice(Math.max(end, column) - 1, 0, ' ');
  return { line, column: column - 1, cells };
}

export class Predictor {
  mode: PredictionMode;
  /** Nothing can arrive now, so waiting says nothing about the shell. */
  stalled = false;
  readonly #queue: (Edit | Barrier)[] = [];
  /** The last known real line with the cursor. What is in the queue comes on top of it. */
  #base: Row | undefined;
  /** Whether the shell was seen to echo on this line, or is known to at this prompt. */
  #trusted = false;
  /** Where the prompt ended. */
  #lineStart: number | undefined;
  /** The cursor may be inside of the typed text. Otherwise text after it is a suggestion of the shell. */
  #inside = false;
  #prompts: string[] = [];
  #samples: number[] = [];
  #roundTrip: number | undefined;
  #noticeable = false;
  #heardAt = 0;
  #wrongSince: number | undefined;

  constructor(mode: PredictionMode = 'auto') {
    this.mode = mode;
  }

  get roundTripMs(): number | undefined {
    return this.#roundTrip;
  }

  /** Whether predictions would be drawn if there were some. */
  get active(): boolean {
    return this.mode === 'on' || (this.mode === 'auto' && this.#noticeable);
  }

  /** Something went to the machine and came back in this time. */
  measured(ms: number): void {
    this.#samples = [...this.#samples.slice(-15), ms];
    this.#roundTrip = this.#roundTrip === undefined ? ms : this.#roundTrip * 0.75 + ms * 0.25;
    this.#noticeable = this.#roundTrip > (this.#noticeable ? NOTICEABLE_MS.off : NOTICEABLE_MS.on);
  }

  /** Another shell, of which nothing is known. */
  reset(): void {
    this.#queue.length = 0;
    this.#base = undefined;
    this.#lineStart = undefined;
    this.#inside = false;
    this.#distrust();
  }

  /** Takes what was typed, as it is sent. `view`: the screen now. */
  type(text: string, view: ScreenView, now: number): void {
    if (REPLY.test(text)) return;
    if (!view.plain) {
      this.reset();
      return;
    }
    if (this.#queue.length === 0) this.#settle(view);
    const edit = this.#editOf(text, view, now);
    if (edit) this.#queue.push(edit);
    else {
      const enter = /[\r\n]$/.test(text) || text === '\x03' || text === '\x04';
      const row = this.#placed();
      this.#queue.push({
        kind: 'barrier',
        at: now,
        enter,
        line: view.line,
        before: row ? before(row) : null,
      });
    }
  }

  /** Takes the screen after output of the shell. */
  observe(view: ScreenView, now: number): void {
    this.#heardAt = now;
    if (view.plain) this.#follow(view, now);
    else this.reset();
  }

  #follow(view: ScreenView, now: number): void {
    for (let waiting = Infinity; this.#queue.length < waiting;) {
      waiting = this.#queue.length;
      this.#compare(view, now);
      const [first] = this.#queue;
      if (first?.kind === 'barrier' && this.#isPassed(first, view, now)) this.#pass(first);
    }
  }

  /** Has to be called at `dueAt`. Gives up on what the shell did not answer. */
  tick(view: ScreenView, now: number): void {
    const dueAt = this.dueAt;
    if (dueAt === undefined || now < dueAt) return;
    const [first] = this.#queue;
    if (first?.kind === 'barrier') {
      // Not every key has an answer.
      this.#pass(first);
      this.#follow(view, now);
    } else if (this.#trusted) {
      this.#fail(now);
    } else {
      // A password, or a program that reads single keys.
      this.#queue.length = 0;
      this.#base = undefined;
    }
  }

  get dueAt(): number | undefined {
    const [first] = this.#queue;
    if (!first || this.stalled) return undefined;
    const roundTrip = this.#roundTrip ?? 200;
    const answered = this.#heardAt > first.at + EARLIEST * this.#fastest;
    const patience = first.at + (answered ? 2 * roundTrip + 200 : 4 * roundTrip + 1_000);
    return this.#wrongSince === undefined ? patience : Math.min(patience, this.#wrongSince + PIECES_MS);
  }

  /** What to draw above the screen now, if anything. */
  prediction(view: ScreenView): Prediction | undefined {
    if (!this.active || !this.#trusted || !this.#base || !view.plain) return undefined;
    const edits = this.#edits();
    if (edits.length === 0) return undefined;
    const row = this.#after(edits.length);
    const shown = view.line === row.line ? view.cells : [];
    const cells = row.cells.flatMap((text, column) =>
      text === (shown[column] ?? ' ') ? [] : [{ column, text }],
    );
    return {
      line: row.line,
      cells,
      column: row.column,
      tentative: (this.#roundTrip ?? 0) >= TENTATIVE_MS,
    };
  }

  /** Those before the first barrier: only they have a place. */
  #edits(): Edit[] {
    const edits: Edit[] = [];
    for (const entry of this.#queue) {
      if (entry.kind === 'barrier') break;
      edits.push(entry);
    }
    return edits;
  }

  get #fastest(): number {
    return this.#samples.length === 0 ? 0 : Math.min(...this.#samples);
  }

  #mayBeAnswered({ at }: { at: number }, now: number): boolean {
    return now - at >= EARLIEST * this.#fastest;
  }

  #after(count: number): Row {
    if (!this.#base) throw new Error('there is no line to start from');
    return this.#edits()
      .slice(0, count)
      .reduce((row, edit) => apply(row, edit, this.#inside), this.#base);
  }

  /** The line after everything that waits, if that is known. */
  #placed(): Row | undefined {
    if (!this.#base || this.#queue.some(({ kind }) => kind === 'barrier')) return undefined;
    return this.#after(this.#queue.length);
  }

  #editOf(text: string, { cols }: ScreenView, at: number): Edit | undefined {
    const waiting = this.#queue.findLastIndex(({ kind }) => kind === 'barrier');
    const since = this.#queue.slice(waiting + 1);
    // The line is not known yet. What was typed into it is.
    const typed = since.reduce((length, { kind }) => length + (kind === 'char' ? 1 : -1), 0);
    const row = this.#placed();
    const start = this.#lineStart ?? Infinity;
    if (PLAIN_CHARACTER.test(text)) {
      // Where a line wraps, each shell has its own way.
      return row && row.column >= cols - 1 ? undefined : { kind: 'char', char: text, at };
    }
    if (text === '\x7f') {
      const possible = row ? row.column > start : typed > 0;
      return possible ? { kind: 'erase', at } : undefined;
    }
    if (LEFT.includes(text) && row && row.column > start) {
      this.#inside = true;
      return { kind: 'left', at };
    }
    // At the end of the text it does nothing, or takes a suggestion.
    if (RIGHT.includes(text) && row && this.#inside && row.column < endOfText(row))
      return { kind: 'right', at };
    return undefined;
  }

  #isPassed(barrier: Barrier, view: ScreenView, now: number): boolean {
    if (!this.#mayBeAnswered(barrier, now)) return false;
    // The echo of what was typed before Enter comes first.
    return (
      !barrier.enter ||
      barrier.before === null ||
      view.line !== barrier.line ||
      before(view) !== barrier.before
    );
  }

  #pass(barrier: Barrier): void {
    this.#queue.splice(0, this.#queue.indexOf(barrier) + 1);
    this.#base = undefined;
    this.#distrust();
    // Up, Home or Tab leave the cursor anywhere.
    this.#inside = !barrier.enter;
    if (barrier.enter) this.#lineStart = undefined;
  }

  #distrust(): void {
    this.#trusted = false;
    this.#wrongSince = undefined;
  }

  #compare(view: ScreenView, now: number): void {
    const edits = this.#edits();
    if (edits.length === 0) {
      if (this.#queue.length === 0) this.#settle(view);
      return;
    }
    const start = this.#base;
    // The furthest screen that this one can be.
    for (let count = edits.length; start && count >= 0; count--) {
      const last = edits[count - 1];
      if (last && !this.#mayBeAnswered(last, now)) continue;
      if (!isSame(this.#after(count), view)) continue;
      this.#queue.splice(0, count);
      this.#base = view;
      this.#wrongSince = undefined;
      if (last) this.#echoed(view, now - last.at);
      return;
    }
    const barrier = this.#queue.find((entry) => entry.kind === 'barrier');
    // The echo and what followed came at once, so the screens between were never seen.
    if (barrier && this.#isPassed(barrier, view, now)) this.#pass(barrier);
    else if (this.#trusted) this.#wrongSince ??= now;
    else this.#findPlace(view, now);
  }

  /** The echo of this line works: at this prompt, keys can be shown from now on. */
  #echoed(row: Row, ms: number): void {
    this.measured(ms);
    if (this.#trusted) return;
    this.#trusted = true;
    const prompt = row.cells.slice(0, this.#lineStart).join('');
    if (this.#lineStart === undefined || MAY_BE_QUESTION.test(prompt) || this.#prompts.includes(prompt)) {
      return;
    }
    this.#prompts = [...this.#prompts.slice(1 - REMEMBERED_PROMPTS), prompt];
  }

  /** The line came with some of the keys that were typed ahead in it already. */
  #findPlace(view: ScreenView, now: number): void {
    const text = before(view);
    let typed = '';
    let there = 0;
    for (const [index, edit] of this.#edits().entries()) {
      if (edit.kind !== 'char' || !this.#mayBeAnswered(edit, now)) break;
      typed += edit.char;
      if (typed.trim() !== '' && text.endsWith(typed)) there = index + 1;
    }
    this.#queue.splice(0, there);
    this.#startAt(view, view.column - there);
  }

  /** Nothing is on its way, so the screen is as it is. */
  #settle(view: ScreenView): void {
    if (this.#base && isSame(this.#base, view)) {
      this.#base = view;
      return;
    }
    // Somebody else wrote: maybe a program that asks for a password.
    this.#distrust();
    this.#startAt(view, view.column);
  }

  #startAt(view: ScreenView, promptEnd: number): void {
    this.#base = view;
    if (!this.#inside) this.#lineStart = promptEnd;
    else if (this.#lineStart === undefined || view.column < this.#lineStart) return;
    this.#trusted = this.#isKnown(view.cells.slice(0, this.#lineStart).join(''));
  }

  /** It echoed before, or one that ends in the same way did. */
  #isKnown(prompt: string): boolean {
    const end = endOf(prompt);
    return this.#prompts.some((known) => known === prompt || (end !== undefined && endOf(known) === end));
  }

  /** The shell did something else. What is still on its way has no place any more. */
  #fail(now: number): void {
    const last = this.#queue.findLast(({ kind }) => kind !== 'barrier');
    const enter = this.#queue.some((entry) => entry.kind === 'barrier' && entry.enter);
    const { line, column, cells } = this.#base ?? { line: -1, column: 0, cells: [] };
    const prompt = cells.slice(0, this.#lineStart).join('');
    const end = endOf(prompt);
    this.#prompts = this.#prompts.filter(
      (known) => known !== prompt && (end === undefined || endOf(known) !== end),
    );
    this.#queue.length = 0;
    this.#queue.push({
      kind: 'barrier',
      at: last?.at ?? now,
      enter,
      line,
      before: cells.slice(0, column).join(''),
    });
    this.#base = undefined;
    this.#distrust();
  }
}

/** Up to the cursor. After it a shell may show what it wants, such as a suggestion. */
const isSame = (expected: Row, view: Row): boolean =>
  expected.line === view.line && expected.column === view.column && before(expected) === before(view);
