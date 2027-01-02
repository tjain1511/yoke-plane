import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fc } from '@yoke/contracts/testing';
import { afterAll, expect, it } from 'vitest';
import { TurnSpool } from './spool.ts';

const directory = mkdtempSync(join(tmpdir(), 'yoke-spool-'));
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

it('gives every frame back until it is acknowledged, in memory or on disk', () => {
  const step = fc.oneof(
    fc.string({ unit: 'grapheme', maxLength: 12 }).map((frame) => ({ frame })),
    fc.nat(30).map((ack) => ({ ack })),
  );
  const limits = fc.record({ memoryBytes: fc.nat(40), diskBytes: fc.nat(40) });
  fc.assert(
    fc.property(fc.array(step, { maxLength: 40 }), limits, (steps, limits) => {
      const spool = new TurnSpool(join(directory, 'frames'), limits);
      const frames: string[] = [];
      let acked = 0;
      try {
        for (const one of steps) {
          if ('frame' in one) {
            spool.append((seq) => `${String(seq)} ${one.frame}`);
            frames.push(`${String(frames.length + 1)} ${one.frame}`);
          } else {
            spool.ack(one.ack);
            acked = Math.max(acked, Math.min(one.ack, frames.length));
          }
          expect([spool.lastSeq, spool.ackedSeq]).toEqual([frames.length, acked]);
          const held = frames.slice(acked);
          expect(held.map((_, at) => spool.read(acked + at + 1))).toEqual(held);
          if (acked > 0) expect(() => spool.read(acked)).toThrow(RangeError);
          // The caller waits for acknowledgements then, so there has to be something to acknowledge.
          if (spool.full && limits.memoryBytes > 0) expect(held).not.toEqual([]);
        }
      } finally {
        spool.close();
      }
    }),
  );
});
