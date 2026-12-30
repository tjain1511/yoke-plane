import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

/** More than is shown, so that a secret at the cut is still whole when it is looked for. */
const READ_BYTES = 32 * 1024;

/** The end of a file that something still writes. Empty when it cannot be read. */
export function readFileTail(path: string): string {
  let file: number | undefined;
  try {
    file = openSync(path, 'r');
    const { size } = fstatSync(file);
    const buffer = Buffer.alloc(Math.min(size, READ_BYTES));
    const length = readSync(file, buffer, 0, buffer.length, size - buffer.length);
    return buffer.subarray(0, length).toString('utf8');
  } catch {
    return '';
  } finally {
    if (file !== undefined) closeSync(file);
  }
}
