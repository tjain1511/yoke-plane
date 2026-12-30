import { describe, expect, it } from 'vitest';
import { readImageInfo } from './images.ts';

const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === 'string' ? Array.from(part, (character) => character.charCodeAt(0)) : part,
    ),
  );
const PNG = '\x89PNG\r\n\x1a\n';
const png = (width: number[], height: number[]) => bytes(PNG, [0, 0, 0, 13], 'IHDR', width, height, [8, 2]);
const webp = (kind: string, body: number[]) =>
  bytes('RIFF', [40, 0, 0, 0], 'WEBP', kind, [20, 0, 0, 0], body, Array<number>(12).fill(0));
const EXIF = [0xff, 0xe1, 0x00, 0x04, 0xc0, 0xc0];
const frame = (marker: number) => [0xff, marker, 0x00, 0x11, 8, 0x01, 0x2c, 0x02, 0x58, 3];

describe('readImageInfo', () => {
  it.each<[string, Uint8Array, object]>([
    ['PNG', png([0, 0, 1, 0], [0, 0, 0, 16]), { mediaType: 'image/png', width: 256, height: 16 }],
    ['GIF', bytes('GIF89a', [44, 1, 200, 0]), { mediaType: 'image/gif', width: 300, height: 200 }],
    [
      'lossy WebP',
      webp('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, 0x40, 0x01, 0xf0, 0x40]),
      { mediaType: 'image/webp', width: 320, height: 240 },
    ],
    [
      'lossless WebP',
      webp('VP8L', [0x2f, 0x3f, 0xc1, 0x3b, 0x00]),
      { mediaType: 'image/webp', width: 320, height: 240 },
    ],
    [
      'extended WebP',
      webp('VP8X', [0, 0, 0, 0, 0x3f, 0x01, 0x00, 0xef, 0x00, 0x00]),
      { mediaType: 'image/webp', width: 320, height: 240 },
    ],
    [
      'JPEG, whose size comes after other parts',
      bytes([0xff, 0xd8], EXIF, [0xff], frame(0xc0)),
      { mediaType: 'image/jpeg', width: 600, height: 300 },
    ],
    [
      'progressive JPEG',
      bytes([0xff, 0xd8], [0xff, 0xc4, 0, 3, 1], frame(0xc2)),
      { mediaType: 'image/jpeg', width: 600, height: 300 },
    ],
  ])('reads the size of a %s', (_name, image, expected) => {
    expect(readImageInfo(image)).toEqual(expected);
    // Also as a part of something larger, as a socket or a file gives it.
    const larger = new Uint8Array([1, 2, 3, ...image]);
    expect(readImageInfo(larger.subarray(3))).toEqual(expected);
  });

  it.each<[string, Uint8Array]>([
    ['nothing', bytes()],
    ['text', bytes('hello, this is no image at all, whatever it is called')],
    ['an SVG', bytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ['a page', bytes('<!doctype html><script>alert(1)</script>')],
    ['a PDF', bytes('%PDF-1.7 and so on, long enough for every reader')],
    ['a PNG without a size', png([0, 0, 0, 0], [0, 0, 0, 1])],
    ['a cut off PNG', bytes(PNG, [0, 0, 0, 13], 'IHDR', [0, 0])],
    ['a JPEG without a frame', bytes([0xff, 0xd8], EXIF, [0xff, 0xda, 0, 4, 0, 0, 0, 0, 0, 0, 0])],
    ['a JPEG with a part of no length', bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])],
    ['a WebP of an unknown form', webp('ANIM', Array<number>(10).fill(1))],
  ])('is nothing for %s', (_name, input) => {
    expect(readImageInfo(input)).toBeNull();
  });
});
