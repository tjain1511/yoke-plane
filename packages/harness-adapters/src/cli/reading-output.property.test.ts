import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fc } from '@yoke/contracts/testing';
import { afterAll, expect, it } from 'vitest';
import { OutputBuffer, readFileTail } from './file-tail.ts';
import { readJsonLines } from './json-lines.ts';

const text = fc.string({ unit: 'binary', maxLength: 30 });
const directory = mkdtempSync(join(tmpdir(), 'yoke-output-'));
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

it('the lines of a program are the same in whatever parts its output arrives', async () => {
  const object = fc.dictionary(fc.string(), fc.oneof(text, fc.integer()));
  const noise = fc.oneof(
    text.map((one) => one.replaceAll('\n', ' ')),
    fc.constantFrom('', '[1]', '"x"', 'null', '{"a":'),
  );
  const line = fc.oneof(
    object.map((value) => ({ value, line: JSON.stringify(value) })),
    noise.map((line) => ({ value: undefined, line })),
  );
  await fc.assert(
    fc.asyncProperty(fc.array(line), fc.array(fc.nat(400)), fc.boolean(), async (lines, cuts, ends) => {
      const output = Buffer.from(lines.map(({ line }) => line).join('\n') + (ends ? '\n' : ''));
      const places = [0, ...cuts.sort((a, b) => a - b), output.length];
      // Also in the middle of a character.
      const parts = places.slice(1).map((end, at) => output.subarray(places[at], end));
      const read: unknown[] = [];
      for await (const one of readJsonLines(Readable.from(parts, { objectMode: false }))) read.push(one);
      expect(read).toEqual(
        lines.flatMap(({ value }) => (value ? [JSON.parse(JSON.stringify(value)) as unknown] : [])),
      );
    }),
  );
});

it('the end of an output is its last whole characters, and as much as was asked for', () => {
  const path = join(directory, 'log');
  fc.assert(
    fc.property(fc.array(text), fc.integer({ min: 1, max: 60 }), (pieces, wanted) => {
      const all = pieces.join('');
      writeFileSync(path, all);
      const bytes = Buffer.byteLength(all);
      const tail = readFileTail(path)(wanted);
      expect(tail.bytes).toBe(bytes);
      expect(all.endsWith(tail.text)).toBe(true);
      const length = Buffer.byteLength(tail.text);
      expect(length).toBeLessThanOrEqual(wanted);
      // The rest of one character at most is missing.
      expect(length).toBeGreaterThan(Math.min(wanted, bytes) - 4);

      const told = new OutputBuffer(60);
      for (const piece of pieces) told.add(piece);
      expect(told.read(wanted)).toEqual({ text: all.slice(-wanted), bytes });
    }),
  );
});
