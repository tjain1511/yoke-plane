export interface Table {
  header: string[];
  rows: string[][];
  /** There is more in the text than these rows. */
  more: boolean;
}

/** What most lines of the first few are divided by. A name can say it better than a guess. */
function separatorOf(text: string, path: string): string {
  if (/\.tsv$/i.test(path)) return '\t';
  const [start = ''] = text.split('\n', 1);
  const count = (one: string) => start.split(one).length;
  return [',', ';', '\t'].reduce((best, one) => (count(one) > count(best) ? one : best));
}

/**
 * The first rows of a file with separated values (RFC 4180). `complete`: the text is all of the file; of
 * another one the last row may be cut off, so it is left out.
 */
export function readTable(
  text: string,
  { path, limit, complete }: { path: string; limit: number; complete: boolean },
): Table {
  const separator = separatorOf(text, path);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let at = text.startsWith('\uFEFF') ? 1 : 0;
  // The names of the columns are a row too.
  for (; at < text.length && rows.length <= limit; at++) {
    const letter = text.charAt(at);
    if (quoted) {
      if (letter !== '"') field += letter;
      else if (text.charAt(at + 1) === '"') {
        field += '"';
        at++;
      } else quoted = false;
    } else if (letter === '"' && field === '') quoted = true;
    else if (letter === separator) {
      row.push(field);
      field = '';
    } else if (letter === '\n') {
      row.push(field.replace(/\r$/, ''));
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      field = '';
    } else field += letter;
  }
  const ended = at >= text.length;
  if (ended && complete && (field !== '' || row.length > 0)) rows.push([...row, field]);
  const [header = [], ...rest] = rows;
  return { header, rows: rest.slice(0, limit), more: !ended || !complete || rest.length > limit };
}
