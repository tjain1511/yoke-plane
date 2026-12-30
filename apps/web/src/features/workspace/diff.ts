/** One line of a diff, with its number before and after. */
export interface DiffLine {
  kind: 'same' | 'added' | 'removed';
  before: number | null;
  after: number | null;
  text: string;
}
export interface Hunk {
  /** Where it is, as git says it, for example the function around it. */
  title: string;
  /** Lines between the one before and this one that are not shown. */
  skipped: number;
  lines: DiffLine[];
}
/** What stands beside each other: a line before and the one that took its place. */
export interface Pair {
  before: DiffLine | null;
  after: DiffLine | null;
}

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** Reads what `git diff` prints for one file. What comes before the first change repeats the name. */
export function parseDiff(text: string): Hunk[] {
  const hunks: Hunk[] = [];
  let [before, after] = [1, 1];
  // The numbers in the header say how long it is, so that a line like `--- a` in a file is no header.
  let [left, right] = [0, 0];
  for (const line of text.split('\n')) {
    const hunk = hunks.at(-1);
    if (hunk && (left > 0 || right > 0)) {
      const kind = line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : 'same';
      if (line.startsWith('\\')) continue;
      hunk.lines.push({
        kind,
        before: kind === 'added' ? null : before,
        after: kind === 'removed' ? null : after,
        text: line.slice(1),
      });
      if (kind !== 'added') [before, left] = [before + 1, left - 1];
      if (kind !== 'removed') [after, right] = [after + 1, right - 1];
      continue;
    }
    const [, from, lengthBefore = '1', to, lengthAfter = '1', title = ''] = HEADER.exec(line) ?? [];
    if (from === undefined || to === undefined) continue;
    [left, right] = [Number(lengthBefore), Number(lengthAfter)];
    // Of nothing, git gives the line in front.
    const [first, next] = [
      left === 0 ? Number(from) + 1 : Number(from),
      right === 0 ? Number(to) + 1 : Number(to),
    ];
    hunks.push({ title, skipped: Math.max(0, first - before), lines: [] });
    [before, after] = [first, next];
  }
  return hunks;
}

/** Puts what was removed beside what was added in its place. */
export function sideBySide(lines: readonly DiffLine[]): Pair[] {
  const pairs: Pair[] = [];
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const flush = () => {
    for (let index = 0; index < Math.max(removed.length, added.length); index += 1) {
      pairs.push({ before: removed[index] ?? null, after: added[index] ?? null });
    }
    [removed, added] = [[], []];
  };
  for (const line of lines) {
    if (line.kind === 'removed') {
      // After an added line this is the next change.
      if (added.length > 0) flush();
      removed.push(line);
    } else if (line.kind === 'added') added.push(line);
    else {
      flush();
      pairs.push({ before: line, after: line });
    }
  }
  flush();
  return pairs;
}

/** So many lines from the start, in the hunks they are in. */
export function firstLines(hunks: readonly Hunk[], count: number): Hunk[] {
  const shown: Hunk[] = [];
  let room = count;
  for (const hunk of hunks) {
    if (room <= 0) break;
    shown.push({ ...hunk, lines: hunk.lines.slice(0, room) });
    room -= hunk.lines.length;
  }
  return shown;
}
