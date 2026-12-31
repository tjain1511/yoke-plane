import { describe, expect, it } from 'vitest';
import { describeRange, rangeOf, rangeStart } from './ranges.ts';

describe('a part of a file', () => {
  it.each([
    [undefined, null],
    ['bytes=0-1', { start: 0, end: 1 }],
    ['bytes=4-', { start: 4, end: 9 }],
    ['bytes=4-400', { start: 4, end: 9 }],
    ['bytes=-3', { start: 7, end: 9 }],
    ['bytes=-30', { start: 0, end: 9 }],
    ['bytes=10-', 'unsatisfiable'],
    ['bytes=-0', 'unsatisfiable'],
    ['bytes=5-4', null],
    ['bytes=0-1,4-5', null],
    ['bytes=-', null],
    ['lines=1-2', null],
  ])('reads %s', (header, range) => {
    expect(rangeOf(header, 10)).toEqual(range);
  });

  it('describes the answer', () => {
    expect(describeRange(null, 10)).toMatchObject({ status: 200, headers: { 'content-length': '10' } });
    expect(describeRange({ start: 4, end: 9 }, 10)).toMatchObject({
      status: 206,
      headers: { 'content-length': '6', 'content-range': 'bytes 4-9/10' },
    });
    expect(describeRange('unsatisfiable', 10)).toMatchObject({
      status: 416,
      headers: { 'content-range': 'bytes */10' },
    });
    expect([rangeStart('bytes=7-'), rangeStart('bytes=-7'), rangeStart(undefined)]).toEqual([7, 0, 0]);
  });
});
