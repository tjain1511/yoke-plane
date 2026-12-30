import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  path: string;
  executable: boolean;
  content: Uint8Array;
}
/** The message is for the person who sent the file. */
export class ZipError extends Error {
  override readonly name = 'ZipError';
}

const END = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const SYMLINK = 0o120000;

/**
 * Reads a zip file that is in memory. What comes out never has more than `maxEntries` files and `maxBytes`
 * bytes, whatever the file says about itself. Folders and symbolic links are left out; names are returned
 * as they are, for the caller to check.
 */
export function readZip(
  bytes: Buffer,
  { maxEntries, maxBytes }: { maxEntries: number; maxBytes: number },
): ZipEntry[] {
  try {
    return readEntries(bytes, maxEntries, maxBytes);
  } catch (error) {
    if (error instanceof ZipError) throw error;
    // Offsets that lead out of the file, or data that is not deflated.
    throw new ZipError('the file is not a zip file that can be read');
  }
}

function readEntries(bytes: Buffer, maxEntries: number, maxBytes: number): ZipEntry[] {
  // The end record is last, before a comment of up to 64 KiB.
  let end = bytes.length - 22;
  const first = Math.max(0, end - 0xffff);
  while (end >= first && bytes.readUInt32LE(end) !== END) end--;
  if (end < first) throw new ZipError('the file is not a zip file');
  const count = bytes.readUInt16LE(end + 10);
  if (count > maxEntries) throw new ZipError(`the zip file has more than ${String(maxEntries)} entries`);
  let at = bytes.readUInt32LE(end + 16);
  let left = maxBytes;
  const entries: ZipEntry[] = [];
  for (let index = 0; index < count; index++) {
    if (bytes.readUInt32LE(at) !== CENTRAL) throw new ZipError('the zip file is damaged');
    const flags = bytes.readUInt16LE(at + 8);
    const method = bytes.readUInt16LE(at + 10);
    const packed = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const unixMode = bytes.readUInt32LE(at + 38) >>> 16;
    const local = bytes.readUInt32LE(at + 42);
    const path = bytes.toString('utf8', at + 46, at + 46 + nameLength).replaceAll('\\', '/');
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    if (path.endsWith('/') || (unixMode & 0o170000) === SYMLINK) continue;
    if ((flags & 1) !== 0) throw new ZipError('the zip file is encrypted');
    if (bytes.readUInt32LE(local) !== LOCAL) throw new ZipError('the zip file is damaged');
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const data = bytes.subarray(start, start + packed);
    if (data.length !== packed) throw new ZipError('the zip file is damaged');
    const content = unpack(method, data, left);
    left -= content.length;
    entries.push({ path, executable: (unixMode & 0o111) !== 0, content });
  }
  return entries;
}

function unpack(method: number, data: Buffer, left: number): Buffer {
  const tooLarge = () => new ZipError('what is in the zip file is too large');
  if (method === 0) {
    if (data.length > left) throw tooLarge();
    return data;
  }
  if (method !== 8) throw new ZipError('the zip file is packed in a way that is not supported');
  try {
    return inflateRawSync(data, { maxOutputLength: Math.max(1, left) });
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge();
    throw error;
  }
}
