import { constants, type Stats } from 'node:fs';
import {
  chmod,
  type FileHandle,
  link,
  lstat,
  lutimes,
  mkdir,
  open,
  readdir,
  readlink,
  realpath,
  rename,
  rmdir,
  stat,
  symlink,
  truncate,
  unlink,
} from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';

/** Packets of version 3 of the protocol, which everybody speaks (draft-ietf-secsh-filexfer-02). */
const REQUEST = {
  init: 1,
  open: 3,
  close: 4,
  read: 5,
  write: 6,
  lstat: 7,
  fstat: 8,
  setstat: 9,
  fsetstat: 10,
  opendir: 11,
  readdir: 12,
  remove: 13,
  mkdir: 14,
  rmdir: 15,
  realpath: 16,
  stat: 17,
  rename: 18,
  readlink: 19,
  symlink: 20,
  extended: 200,
} as const;
const ANSWER = { version: 2, status: 101, handle: 102, data: 103, name: 104, attrs: 105 } as const;
const STATUS = {
  ok: 0,
  eof: 1,
  noSuchFile: 2,
  denied: 3,
  failure: 4,
  badMessage: 5,
  unsupported: 8,
} as const;
const OPEN = { read: 1, write: 2, append: 4, create: 8, truncate: 16, exclusive: 32 } as const;
const HAS = { size: 1, owner: 2, mode: 4, times: 8 } as const;

const VERSION = 3;
/** Clients ask for 32 KiB, or for 256 KiB when they know the server. */
const MAX_PACKET = 512 * 1024;
const MAX_READ = 256 * 1024;
const MAX_HANDLES = 256;
const NAMES_AT_ONCE = 100;

class SftpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

class Reader {
  readonly #data: Buffer;
  #at = 0;
  constructor(data: Buffer) {
    this.#data = data;
  }
  #take(length: number): Buffer {
    const from = this.#at;
    if (from + length > this.#data.length) throw new SftpError(STATUS.badMessage, 'the packet is too short');
    this.#at += length;
    return this.#data.subarray(from, this.#at);
  }
  byte(): number {
    return this.#take(1).readUInt8();
  }
  number(): number {
    return this.#take(4).readUInt32BE();
  }
  long(): number {
    return Number(this.#take(8).readBigUInt64BE());
  }
  bytes(): Buffer {
    return this.#take(this.number());
  }
  text(): string {
    return this.bytes().toString('utf8');
  }
}

const number = (value: number): Buffer => {
  const data = Buffer.alloc(4);
  data.writeUInt32BE(Math.trunc(value) >>> 0);
  return data;
};
const long = (value: number): Buffer => {
  const data = Buffer.alloc(8);
  data.writeBigUInt64BE(BigInt(Math.max(0, Math.trunc(value))));
  return data;
};
const text = (value: string | Buffer): Buffer => {
  const data = Buffer.from(value);
  return Buffer.concat([number(data.length), data]);
};

interface Attributes {
  size?: number;
  mode?: number;
  times?: { accessed: number; modified: number };
}
function readAttributes(from: Reader): Attributes {
  const flags = from.number();
  const attributes: Attributes = {};
  if (flags & HAS.size) attributes.size = from.long();
  // Files belong to whoever works on the machine, whatever a client wants.
  if (flags & HAS.owner) {
    from.number();
    from.number();
  }
  if (flags & HAS.mode) attributes.mode = from.number() & 0o7777;
  if (flags & HAS.times) attributes.times = { accessed: from.number(), modified: from.number() };
  return attributes;
}
const attributesOf = (stats: Stats): Buffer =>
  Buffer.concat([
    number(HAS.size | HAS.owner | HAS.mode | HAS.times),
    long(stats.size),
    number(stats.uid),
    number(stats.gid),
    number(stats.mode),
    number(stats.atimeMs / 1000),
    number(stats.mtimeMs / 1000),
  ]);

const KINDS: Record<number, string> = {
  [constants.S_IFDIR]: 'd',
  [constants.S_IFLNK]: 'l',
  [constants.S_IFIFO]: 'p',
  [constants.S_IFSOCK]: 's',
  [constants.S_IFCHR]: 'c',
  [constants.S_IFBLK]: 'b',
};
/** A line as of `ls -l`, which some clients show to people. */
function longName(name: string, stats: Stats): string {
  const kind = KINDS[stats.mode & constants.S_IFMT] ?? '-';
  const rights = [6, 3, 0]
    .map((shift) => (stats.mode >> shift) & 7)
    .map((bits) => `${bits & 4 ? 'r' : '-'}${bits & 2 ? 'w' : '-'}${bits & 1 ? 'x' : '-'}`)
    .join('');
  const when = stats.mtime.toISOString().slice(0, 16).replace('T', ' ');
  return [kind + rights, stats.nlink, stats.uid, stats.gid, stats.size, when, name].join(' ');
}

type Handle =
  { kind: 'file'; file: FileHandle; append: boolean } | { kind: 'directory'; path: string; names: string[] };

/**
 * Answers one SFTP client with the files that this process may reach, from `directory` on. SSH ends at the
 * control plane, and images of machines need not have a server for this (ADR 0039).
 */
export async function serveSftp(
  { input, output }: { input: Readable; output: Writable },
  directory: string,
): Promise<void> {
  const server = new SftpServer(directory);
  let data: Buffer = Buffer.alloc(0);
  try {
    for await (const chunk of input) {
      data = Buffer.concat([data, chunk as Buffer]);
      while (data.length >= 4) {
        const size = data.readUInt32BE();
        if (size === 0 || size > MAX_PACKET) throw new Error('the client does not speak SFTP');
        if (data.length < size + 4) break;
        const answer = await server.answer(data.subarray(4, size + 4));
        data = data.subarray(size + 4);
        if (!output.write(Buffer.concat([number(answer.length), answer]))) await drained(output);
        if (output.destroyed) return;
      }
    }
  } finally {
    await server.close();
  }
}

const drained = (output: Writable): Promise<void> =>
  new Promise((resolve) => {
    const goOn = () => {
      output.off('drain', goOn);
      output.off('close', goOn);
      resolve();
    };
    output.on('drain', goOn);
    output.on('close', goOn);
  });

class SftpServer {
  readonly #directory: string;
  readonly #handles = new Map<string, Handle>();
  #lastHandle = 0;

  constructor(directory: string) {
    this.#directory = directory;
  }

  async close(): Promise<void> {
    for (const handle of this.#handles.values()) {
      if (handle.kind === 'file') await handle.file.close().catch(() => undefined);
    }
    this.#handles.clear();
  }

  async answer(packet: Buffer): Promise<Buffer> {
    const from = new Reader(packet);
    const type = from.byte();
    if (type === REQUEST.init) {
      const extensions = ['posix-rename@openssh.com', 'hardlink@openssh.com', 'fsync@openssh.com'];
      return Buffer.concat([
        Buffer.of(ANSWER.version),
        number(VERSION),
        ...extensions.flatMap((name) => [text(name), text('1')]),
      ]);
    }
    const id = number(from.number());
    try {
      const [kind, body] = await this.#do(type, from);
      return Buffer.concat([Buffer.of(kind), id, body]);
    } catch (error) {
      const { status, message } = describe(error);
      return Buffer.concat([Buffer.of(ANSWER.status), id, number(status), text(message), text('')]);
    }
  }

  async #do(type: number, from: Reader): Promise<[number, Buffer]> {
    const path = () => resolve(this.#directory, from.text());
    switch (type) {
      case REQUEST.open: {
        const name = path();
        const wanted = from.number();
        const { mode } = readAttributes(from);
        this.#makeRoom();
        const file = await open(name, flagsOf(wanted), mode ?? 0o666);
        return this.#remember({ kind: 'file', file, append: (wanted & OPEN.append) !== 0 });
      }
      case REQUEST.close: {
        const key = from.text();
        const handle = this.#handles.get(key);
        if (!handle) throw new SftpError(STATUS.failure, 'unknown handle');
        this.#handles.delete(key);
        if (handle.kind === 'file') await handle.file.close();
        return DONE;
      }
      case REQUEST.read: {
        const { file } = this.#file(from);
        const position = from.long();
        const data = Buffer.allocUnsafe(Math.min(from.number(), MAX_READ));
        const { bytesRead } = await file.read(data, 0, data.length, position);
        if (bytesRead === 0 && data.length > 0) throw new SftpError(STATUS.eof, 'end of file');
        return [ANSWER.data, text(data.subarray(0, bytesRead))];
      }
      case REQUEST.write: {
        const { file, append } = this.#file(from);
        const position = from.long();
        const data = from.bytes();
        for (let done = 0; done < data.length;) {
          const at = append ? null : position + done;
          const { bytesWritten } = await file.write(data, done, data.length - done, at);
          done += bytesWritten;
        }
        return DONE;
      }
      case REQUEST.lstat:
        return [ANSWER.attrs, attributesOf(await lstat(path()))];
      case REQUEST.stat:
        return [ANSWER.attrs, attributesOf(await stat(path()))];
      case REQUEST.fstat:
        return [ANSWER.attrs, attributesOf(await this.#file(from).file.stat())];
      case REQUEST.setstat: {
        const name = path();
        const { size, mode, times } = readAttributes(from);
        if (size !== undefined) await truncate(name, size);
        if (mode !== undefined) await chmod(name, mode);
        if (times) await lutimes(name, times.accessed, times.modified);
        return DONE;
      }
      case REQUEST.fsetstat: {
        const { file } = this.#file(from);
        const { size, mode, times } = readAttributes(from);
        if (size !== undefined) await file.truncate(size);
        if (mode !== undefined) await file.chmod(mode);
        if (times) await file.utimes(times.accessed, times.modified);
        return DONE;
      }
      case REQUEST.opendir: {
        const name = path();
        this.#makeRoom();
        const names = ['.', '..', ...(await readdir(name))];
        return this.#remember({ kind: 'directory', path: name, names });
      }
      case REQUEST.readdir:
        return this.#names(from);
      case REQUEST.remove:
        await unlink(path());
        return DONE;
      case REQUEST.mkdir: {
        const name = path();
        await mkdir(name, readAttributes(from).mode ?? 0o777);
        return DONE;
      }
      case REQUEST.rmdir:
        await rmdir(path());
        return DONE;
      case REQUEST.realpath: {
        const name = path();
        // Clients ask for names of files that they are about to make, too.
        return named(await realpath(name).catch(() => name));
      }
      case REQUEST.rename: {
        const [before, after] = [path(), path()];
        // The protocol says so, and clients rely on it.
        if (await exists(after)) throw new SftpError(STATUS.failure, 'the new name is taken');
        await rename(before, after);
        return DONE;
      }
      case REQUEST.readlink:
        return named(await readlink(path()));
      case REQUEST.symlink: {
        // OpenSSH sends them in this order, against the text of the protocol, and so everybody does.
        const target = from.text();
        await symlink(target, path());
        return DONE;
      }
      case REQUEST.extended:
        return this.#extended(from.text(), from, path);
      default:
        throw new SftpError(STATUS.unsupported, 'unsupported request');
    }
  }

  async #extended(name: string, from: Reader, path: () => string): Promise<[number, Buffer]> {
    switch (name) {
      case 'posix-rename@openssh.com':
        await rename(path(), path());
        return DONE;
      case 'hardlink@openssh.com':
        await link(path(), path());
        return DONE;
      case 'fsync@openssh.com':
        await this.#file(from).file.sync();
        return DONE;
      default:
        throw new SftpError(STATUS.unsupported, 'unsupported request');
    }
  }

  async #names(from: Reader): Promise<[number, Buffer]> {
    const handle = this.#handles.get(from.text());
    if (handle?.kind !== 'directory') throw new SftpError(STATUS.failure, 'not an open directory');
    const entries: Buffer[] = [];
    while (entries.length === 0) {
      const names = handle.names.splice(0, NAMES_AT_ONCE);
      if (names.length === 0) throw new SftpError(STATUS.eof, 'no more names');
      for (const name of names) {
        // It may have gone since.
        const stats = await lstat(resolve(handle.path, name)).catch(() => undefined);
        if (stats)
          entries.push(Buffer.concat([text(name), text(longName(name, stats)), attributesOf(stats)]));
      }
    }
    return [ANSWER.name, Buffer.concat([number(entries.length), ...entries])];
  }

  #makeRoom(): void {
    if (this.#handles.size >= MAX_HANDLES) throw new SftpError(STATUS.failure, 'too many open files');
  }
  #remember(handle: Handle): [number, Buffer] {
    const key = String(++this.#lastHandle);
    this.#handles.set(key, handle);
    return [ANSWER.handle, text(key)];
  }
  #file(from: Reader): Extract<Handle, { kind: 'file' }> {
    const handle = this.#handles.get(from.text());
    if (handle?.kind !== 'file') throw new SftpError(STATUS.failure, 'not an open file');
    return handle;
  }
}

const DONE: [number, Buffer] = [ANSWER.status, Buffer.concat([number(STATUS.ok), text('done'), text('')])];
const named = (name: string): [number, Buffer] => [
  ANSWER.name,
  Buffer.concat([number(1), text(name), text(name), number(0)]),
];
const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

function flagsOf(wanted: number): number {
  const { O_RDONLY, O_WRONLY, O_RDWR, O_APPEND, O_CREAT, O_TRUNC, O_EXCL } = constants;
  const both = OPEN.read | OPEN.write;
  let flags = (wanted & both) === both ? O_RDWR : wanted & OPEN.write ? O_WRONLY : O_RDONLY;
  if (wanted & OPEN.append) flags |= O_APPEND;
  if (wanted & OPEN.create) flags |= O_CREAT;
  if (wanted & OPEN.truncate) flags |= O_TRUNC;
  if (wanted & OPEN.exclusive) flags |= O_EXCL;
  return flags;
}

function describe(error: unknown): { status: number; message: string } {
  if (error instanceof SftpError) return error;
  const { code } = error as NodeJS.ErrnoException;
  switch (code) {
    case 'ENOENT':
    case 'ENOTDIR':
      return { status: STATUS.noSuchFile, message: 'no such file' };
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return { status: STATUS.denied, message: 'permission denied' };
    default:
      return { status: STATUS.failure, message: code === undefined ? 'failed' : `failed (${code})` };
  }
}
