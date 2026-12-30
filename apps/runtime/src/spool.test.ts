import { existsSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { TurnSpool } from './spool.ts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'yoke-spool-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it('continues on disk, reads every frame back, and reports when it is full', () => {
  const file = join(dir, 'spool', 't.frames');
  const spool = new TurnSpool(file, { memoryBytes: 30, diskBytes: 60 });
  const frame = (seq: number) => `frame-é-${String(seq).padStart(2, '0')}`; // 11 bytes
  for (let i = 1; i <= 8; i++) {
    expect(spool.full).toBe(false);
    spool.append(frame);
  }
  expect(existsSync(file)).toBe(true);
  spool.append(frame);
  expect(spool.full).toBe(true);
  for (let seq = 1; seq <= 9; seq++) expect(spool.read(seq)).toBe(frame(seq));

  spool.ack(4);
  spool.ack(2);
  expect(spool.ackedSeq).toBe(4);
  expect(() => spool.read(4)).toThrow(RangeError);
  expect(spool.read(5)).toBe(frame(5));

  spool.ack(99);
  expect(spool.ackedSeq).toBe(9);
  expect(statSync(file).size).toBe(0);
  spool.append(frame);
  expect(spool.read(10)).toBe(frame(10));
  spool.close();
  expect(existsSync(file)).toBe(false);
});

it('keeps frames in memory when the disk cannot be used', () => {
  writeFileSync(join(dir, 'spool'), 'a file where the directory should be');
  const spool = new TurnSpool(join(dir, 'spool', 't.frames'), { memoryBytes: 1, diskBytes: 1_000 });
  for (let i = 0; i < 3; i++) spool.append(String);
  expect([1, 2, 3].map((seq) => spool.read(seq))).toEqual(['1', '2', '3']);
  expect(spool.full).toBe(true);
});
