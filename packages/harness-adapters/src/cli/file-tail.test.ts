import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { OutputBuffer, readFileTail } from './file-tail.ts';

const directory = mkdtempSync(join(tmpdir(), 'yoke-tail-'));
afterEach(() => {
  rmSync(join(directory, 'log'), { force: true });
});

it('reads the end of a file that grows, and how large it is', () => {
  const path = join(directory, 'log');
  const read = readFileTail(path);
  expect(read(10)).toEqual({ text: '', bytes: 0 });
  writeFileSync(path, 'one\ntwo\n');
  expect(read(4)).toEqual({ text: 'two\n', bytes: 8 });
  appendFileSync(path, 'three\n');
  expect(read(100)).toEqual({ text: 'one\ntwo\nthree\n', bytes: 14 });
});

it('does not begin in the middle of a character', () => {
  const path = join(directory, 'log');
  writeFileSync(path, 'aé✓b');
  expect(readFileTail(path)(3).text).toBe('b');
  expect(readFileTail(path)(4).text).toBe('✓b');
});

it('keeps the end of what only the protocol tells, and counts all of it', () => {
  const output = new OutputBuffer(10);
  for (let line = 0; line < 100; line++) output.add(`${String(line)}\n`);
  expect(output.read(6)).toEqual({ text: '98\n99\n', bytes: 290 });
  output.set('whole');
  expect(output.read(100)).toEqual({ text: 'whole', bytes: 5 });
});
