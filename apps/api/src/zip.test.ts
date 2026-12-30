import { describe, expect, it } from 'vitest';
import { zipOf } from './testing/zip.ts';
import { readZip, ZipError } from './zip.ts';

const LIMITS = { maxEntries: 10, maxBytes: 1_000 };
const read = (bytes: Buffer, limits = LIMITS) =>
  readZip(bytes, limits).map(({ content, ...entry }) => ({
    ...entry,
    text: Buffer.from(content).toString(),
  }));

describe('readZip', () => {
  it('gives the files, their text and whether they can be run', () => {
    expect(read(zipOf({ 'a/SKILL.md': 'text', 'a/run.sh': '#!/bin/sh\n', 'a/': '' }))).toEqual([
      { path: 'a/SKILL.md', executable: false, text: 'text' },
      { path: 'a/run.sh', executable: true, text: '#!/bin/sh\n' },
    ]);
  });

  it('stops at its limits, whatever the file says about itself', () => {
    const large = zipOf({ a: 'x'.repeat(5_000) });
    expect(() => read(large)).toThrow(/too large/);
    // The sizes that it states are not believed.
    large.writeUInt32LE(1, large.indexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 24);
    expect(() => read(large)).toThrow(/too large/);
    expect(() => read(zipOf({ a: 'x'.repeat(600), b: 'x'.repeat(600) }))).toThrow(/too large/);
    expect(() => read(zipOf({ a: '', b: '' }), { ...LIMITS, maxEntries: 1 })).toThrow(/more than 1/);
  });

  it('refuses what is damaged with a sentence', () => {
    const whole = zipOf({ a: 'text' });
    const broken = Buffer.from(whole);
    // Leads out of the file.
    broken.writeUInt32LE(0xfffffff0, broken.length - 6);
    for (const bytes of [Buffer.alloc(0), Buffer.from('no zip file'), whole.subarray(0, 40), broken]) {
      expect(() => read(bytes)).toThrow(ZipError);
    }
  });
});
