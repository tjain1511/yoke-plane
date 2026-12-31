import type { FileKind } from '@yoke/contracts';
import { readImageInfo } from './images.ts';

export interface FileType {
  fileKind: FileKind;
  mediaType: string;
}

/** How much of a file is needed to tell its type. */
export const FILE_HEAD_BYTES = 8 * 1024;

const extensionOf = (path: string): string => /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';

/** Only names. A file with one of them that is not text counts by its bytes. */
const TEXT_TYPES: Record<string, string> = {
  csv: 'text/csv',
  json: 'application/json',
  svg: 'image/svg+xml',
  html: 'text/html',
  htm: 'text/html',
  xml: 'application/xml',
};
const BINARY_TYPES: Record<string, string> = {
  zip: 'application/zip',
  gz: 'application/gzip',
  tgz: 'application/gzip',
  tar: 'application/x-tar',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/**
 * What kind of file it is, from its first bytes, and only then from its name. An SVG counts as text: it is
 * a document that can hold scripts. So does HTML, which is only ever shown apart from the product. Sound
 * and video are binary, with the media type that a player needs.
 */
export function fileTypeOf(path: string, head: Uint8Array): FileType {
  const image = readImageInfo(head) ?? imageBySignature(head);
  if (image) return { fileKind: 'image', mediaType: image.mediaType };
  if (startsWith(head, '%PDF-')) return { fileKind: 'pdf', mediaType: 'application/pdf' };
  const extension = extensionOf(path);
  const media = mediaBySignature(head, extension);
  if (media !== null) return { fileKind: 'binary', mediaType: media };
  if (isBinary(head)) {
    return { fileKind: 'binary', mediaType: BINARY_TYPES[extension] ?? 'application/octet-stream' };
  }
  if (['md', 'markdown', 'mdx'].includes(extension)) {
    return { fileKind: 'markdown', mediaType: 'text/markdown' };
  }
  return { fileKind: 'text', mediaType: TEXT_TYPES[extension] ?? 'text/plain' };
}

const startsWith = (bytes: Uint8Array, text: string): boolean =>
  bytes.length >= text.length &&
  Array.from(text).every((letter, index) => bytes[index] === letter.charCodeAt(0));

/** A JPEG can have its size behind more than the head has of it. */
const imageBySignature = (bytes: Uint8Array) =>
  bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    ? { mediaType: 'image/jpeg' }
    : ['avif', 'avis'].includes(brandOf(bytes) ?? '')
      ? { mediaType: 'image/avif' }
      : null;

const textAt = (bytes: Uint8Array, from: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(from, from + length));
/** What a file of the MP4 family says it is made for. */
const brandOf = (bytes: Uint8Array): string | null =>
  textAt(bytes, 4, 4) === 'ftyp' ? textAt(bytes, 8, 4) : null;

/** Sound and video that browsers may play. Where one container has both, the name decides. */
function mediaBySignature(bytes: Uint8Array, extension: string): string | null {
  const brand = brandOf(bytes);
  if (brand !== null) {
    if (brand.startsWith('M4A') || extension === 'm4a') return 'audio/mp4';
    return brand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  }
  // Matroska too, but only WebM is played everywhere.
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return extension === 'weba' ? 'audio/webm' : extension === 'webm' ? 'video/webm' : null;
  }
  if (startsWith(bytes, 'OggS')) return extension === 'ogv' ? 'video/ogg' : 'audio/ogg';
  if (startsWith(bytes, 'RIFF') && textAt(bytes, 8, 4) === 'WAVE') return 'audio/wav';
  if (startsWith(bytes, 'fLaC')) return 'audio/flac';
  const isFrame = bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe6) === 0xe2;
  return startsWith(bytes, 'ID3') || (isFrame && extension === 'mp3') ? 'audio/mpeg' : null;
}

/** As git decides it: a NUL near the start. */
const isBinary = (head: Uint8Array): boolean => head.subarray(0, FILE_HEAD_BYTES).includes(0);

/** What a page may load from beside itself, and as what (ADR 0048). By the name, as pages expect it. */
const PAGE_TYPES: Record<string, string> = {
  ...{ html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', svg: 'image/svg+xml' },
  ...{ css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8' },
  ...{ mjs: 'text/javascript; charset=utf-8', json: 'application/json', txt: 'text/plain; charset=utf-8' },
  ...{ csv: 'text/csv; charset=utf-8' },
  ...{ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' },
  ...{ avif: 'image/avif', ico: 'image/x-icon' },
  ...{ woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf' },
  ...{ mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' },
  ...{ mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4' },
};
export function pageTypeOf(path: string): string | null {
  const extension = extensionOf(path);
  return Object.hasOwn(PAGE_TYPES, extension) ? (PAGE_TYPES[extension] ?? null) : null;
}
/** Whether a file is a document that needs a frame of its own to be shown as people mean it. */
export const isPage = (path: string): boolean => /\.html?$/i.test(path);
export const canBePreviewed = (path: string): boolean => isPage(path) || /\.svg$/i.test(path);
