import { fc, runs } from '@yoke/contracts/testing';
import { expect, it } from 'vitest';
import { fileTypeOf } from './files.ts';
import { readImageInfo } from './images.ts';

/** Files begin with what says their type, and then anything can follow, or nothing. */
const START = [
  '\x89PNG\r\n\x1a\n\0\0\0\rIHDR',
  'GIF89a',
  'RIFF0000WEBPVP8 ',
  'RIFF0000WEBPVP8L',
  'RIFF0000WEBPVP8X',
];
const start = fc.constantFrom(
  ...[
    '',
    ...START,
    '\xff\xd8\xff',
    '\xff\xd8\xff\xe0\0\x04..\xff\xc0',
    '%PDF-',
    '\0\0\0\x20ftypavif',
    'ID3',
    'OggS',
  ],
  ...['\x1a\x45\xdf\xa3', 'RIFF0000WAVE'],
);
const file = fc
  .tuple(start, fc.uint8Array({ maxLength: 60 }), fc.nat(70))
  .map(([head, rest, length]) => Buffer.concat([Buffer.from(head, 'latin1'), rest]).subarray(0, length));

it('any bytes have a type, and only an image with a size has one that can be sent', () => {
  fc.assert(
    fc.property(file, fc.string(), (bytes, path) => {
      const type = fileTypeOf(path, bytes);
      const image = readImageInfo(bytes);
      if (!image) return;
      expect(type).toEqual({ fileKind: 'image', mediaType: image.mediaType });
      expect(Math.min(image.width, image.height)).toBeGreaterThan(0);
    }),
    runs(10),
  );
});
