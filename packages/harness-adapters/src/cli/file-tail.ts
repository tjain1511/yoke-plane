import type { ActivityOutput } from '@yoke/contracts';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

/** Gives the end of an output, as many bytes as were asked for or a little more, and how much there is. */
export type OutputReader = (bytes: number) => ActivityOutput;

/** The end of a file that something still writes. Empty when it cannot be read. */
export const readFileTail =
  (path: string): OutputReader =>
  (bytes) => {
    let file: number | undefined;
    try {
      file = openSync(path, 'r');
      const { size } = fstatSync(file);
      const buffer = Buffer.alloc(Math.min(size, bytes));
      const length = readSync(file, buffer, 0, buffer.length, size - buffer.length);
      return { text: fromFullCharacter(buffer.subarray(0, length)), bytes: size };
    } catch {
      return { text: '', bytes: 0 };
    } finally {
      if (file !== undefined) closeSync(file);
    }
  };

/** A cut can go through the middle of a character. */
function fromFullCharacter(buffer: Buffer): string {
  let start = 0;
  while (start < 3 && start < buffer.length && ((buffer[start] ?? 0) & 0xc0) === 0x80) start++;
  return buffer.subarray(start).toString('utf8');
}

/** Output that only the protocol tells. Keeps the end of it. */
export class OutputBuffer {
  readonly #limit: number;
  #text = '';
  #bytes = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  add(text: string): void {
    this.#bytes += Buffer.byteLength(text);
    const joined = this.#text + text;
    // Not at every piece: that would copy all of it each time.
    this.#text = joined.length > this.#limit * 2 ? joined.slice(-this.#limit) : joined;
  }

  /** The whole of it, once it is known. */
  set(text: string): void {
    this.#text = '';
    this.#bytes = 0;
    this.add(text);
  }

  readonly read: OutputReader = (bytes) => ({ text: this.#text.slice(-bytes), bytes: this.#bytes });
}
