import type { ImageMediaType } from '@yoke/contracts';

export interface ImageInfo {
  mediaType: ImageMediaType;
  width: number;
  height: number;
}

/**
 * What an image is, from its own bytes: the signature decides the type, never a name or a claim. Null for
 * everything that is not one of the types people may send, or that is cut off before its size.
 */
export function readImageInfo(bytes: Uint8Array): ImageInfo | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (const read of [png, gif, webp, jpeg]) {
    const info = read(bytes, view);
    if (info) return info.width > 0 && info.height > 0 ? info : null;
  }
  return null;
}

type Reader = (bytes: Uint8Array, view: DataView) => ImageInfo | null;

const text = (bytes: Uint8Array, from: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(from, from + length));

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png: Reader = (bytes, view) =>
  bytes.length >= 24 && PNG.every((byte, index) => bytes[index] === byte) && text(bytes, 12, 4) === 'IHDR'
    ? { mediaType: 'image/png', width: view.getUint32(16), height: view.getUint32(20) }
    : null;

const gif: Reader = (bytes, view) =>
  bytes.length >= 10 && ['GIF87a', 'GIF89a'].includes(text(bytes, 0, 6))
    ? { mediaType: 'image/gif', width: view.getUint16(6, true), height: view.getUint16(8, true) }
    : null;

/** One of three forms: lossy (`VP8 `), lossless (`VP8L`) and with more parts (`VP8X`). */
const webp: Reader = (bytes, view) => {
  if (bytes.length < 30 || text(bytes, 0, 4) !== 'RIFF' || text(bytes, 8, 4) !== 'WEBP') return null;
  const size = (width: number, height: number): ImageInfo => ({ mediaType: 'image/webp', width, height });
  const uint24 = (at: number) => view.getUint16(at, true) + view.getUint8(at + 2) * 0x10000;
  switch (text(bytes, 12, 4)) {
    case 'VP8 ':
      return uint24(23) === 0x2a019d
        ? size(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff)
        : null;
    case 'VP8L': {
      if (view.getUint8(20) !== 0x2f) return null;
      const bits = view.getUint32(21, true);
      return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    case 'VP8X':
      return size(uint24(24) + 1, uint24(27) + 1);
    default:
      return null;
  }
};

/** The markers that start a frame. C4, C8 and CC lie between them and mean something else. */
const isFrame = (marker: number) => marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

/** The size is in the frame header, which comes after parts of any length. */
const jpeg: Reader = (bytes, view) => {
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return null;
  let at = 2;
  while (at + 9 <= bytes.length) {
    if (view.getUint8(at) !== 0xff) return null;
    const marker = view.getUint8(at + 1);
    // Any number of FF may stand in front of a marker.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (isFrame(marker)) {
      return { mediaType: 'image/jpeg', width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    }
    const length = view.getUint16(at + 2);
    // The image itself starts before any frame did, or a part that cannot be.
    if (marker === 0xda || marker === 0xd9 || length < 2) return null;
    at += 2 + length;
  }
  return null;
};
