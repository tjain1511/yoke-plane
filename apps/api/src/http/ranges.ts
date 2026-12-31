/** A part of a file, both ends included. */
export interface ByteRange {
  start: number;
  end: number;
}

const SINGLE = /^bytes=(\d*)-(\d*)$/;

/** Where the wanted part begins, before the size of the file is known. */
export const rangeStart = (header: string | undefined): number => Number(SINGLE.exec(header ?? '')?.[1] ?? 0);

/**
 * What a `Range` header asks for (RFC 9110, 14.2). Null: all of it, also when several parts are wanted or
 * the header makes no sense, which a server may do. `unsatisfiable`: there is nothing at that place.
 */
export function rangeOf(header: string | undefined, bytes: number): ByteRange | 'unsatisfiable' | null {
  const [, first = '', last = ''] = SINGLE.exec(header ?? '') ?? [];
  if (first === '' && last === '') return null;
  if (first === '') {
    const length = Number(last);
    if (length === 0 || bytes === 0) return 'unsatisfiable';
    return { start: Math.max(0, bytes - length), end: bytes - 1 };
  }
  const start = Number(first);
  if (last !== '' && Number(last) < start) return null;
  if (start >= bytes) return 'unsatisfiable';
  return { start, end: last === '' ? bytes - 1 : Math.min(Number(last), bytes - 1) };
}

/** The status and the headers of an answer with this part. */
export function describeRange(
  range: ByteRange | 'unsatisfiable' | null,
  bytes: number,
): { status: 200 | 206 | 416; headers: Record<string, string> } {
  const headers = { 'accept-ranges': 'bytes' };
  if (range === null) return { status: 200, headers: { ...headers, 'content-length': String(bytes) } };
  if (range === 'unsatisfiable') {
    return { status: 416, headers: { ...headers, 'content-range': `bytes */${String(bytes)}` } };
  }
  const { start, end } = range;
  return {
    status: 206,
    headers: {
      ...headers,
      'content-length': String(end - start + 1),
      'content-range': `bytes ${String(start)}-${String(end)}/${String(bytes)}`,
    },
  };
}
