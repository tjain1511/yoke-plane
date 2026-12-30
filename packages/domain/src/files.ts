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
  xml: 'application/xml',
};
const BINARY_TYPES: Record<string, string> = {
  zip: 'application/zip',
  gz: 'application/gzip',
  tgz: 'application/gzip',
  tar: 'application/x-tar',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/**
 * What kind of file it is, from its first bytes, and only then from its name. An SVG counts as text: it is
 * a document that can hold scripts. So does HTML, which is never shown as a page.
 */
export function fileTypeOf(path: string, head: Uint8Array): FileType {
  const image = readImageInfo(head) ?? imageBySignature(head);
  if (image) return { fileKind: 'image', mediaType: image.mediaType };
  if (startsWith(head, '%PDF-')) return { fileKind: 'pdf', mediaType: 'application/pdf' };
  const extension = extensionOf(path);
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
  bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? { mediaType: 'image/jpeg' } : null;

/** As git decides it: a NUL near the start. */
const isBinary = (head: Uint8Array): boolean => head.subarray(0, FILE_HEAD_BYTES).includes(0);
