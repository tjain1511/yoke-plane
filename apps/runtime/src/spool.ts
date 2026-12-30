import { closeSync, ftruncateSync, mkdirSync, openSync, readSync, rmSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

export interface SpoolLimits {
  /** Bytes kept in memory per turn. Later frames go to disk. */
  memoryBytes: number;
  /** Bytes on disk per turn. At this point the turn has to wait for acknowledgements. */
  diskBytes: number;
}
export const DEFAULT_SPOOL_LIMITS: SpoolLimits = { memoryBytes: 4 * 1024 ** 2, diskBytes: 256 * 1024 ** 2 };

/**
 * Holds one turn's frames, numbered from 1, until the control plane acknowledges them. It never
 * drops a frame: when `full`, the caller stops producing.
 */
export class TurnSpool {
  readonly #file: string;
  readonly #limits: SpoolLimits;
  readonly #memory = new Map<number, Buffer>();
  readonly #onDisk = new Map<number, { position: number; length: number }>();
  #memoryBytes = 0;
  #diskBytes = 0;
  #fd: number | undefined;
  #diskFailed = false;
  #last = 0;
  #acked = 0;

  constructor(file: string, limits: SpoolLimits = DEFAULT_SPOOL_LIMITS) {
    this.#file = file;
    this.#limits = limits;
  }

  get lastSeq(): number {
    return this.#last;
  }
  get ackedSeq(): number {
    return this.#acked;
  }
  get full(): boolean {
    const diskFull = this.#diskFailed || this.#diskBytes >= this.#limits.diskBytes;
    return diskFull && this.#memoryBytes >= this.#limits.memoryBytes;
  }

  /** Stores the frame made for the next sequence number. */
  append(makeFrame: (seq: number) => string): void {
    const seq = this.#last + 1;
    const frame = Buffer.from(makeFrame(seq));
    if (this.#memoryBytes < this.#limits.memoryBytes || !this.#writeToDisk(seq, frame)) {
      this.#memory.set(seq, frame);
      this.#memoryBytes += frame.length;
    }
    this.#last = seq;
  }

  read(seq: number): string {
    const frame = this.#memory.get(seq);
    if (frame) return frame.toString();
    const entry = this.#onDisk.get(seq);
    if (!entry || this.#fd === undefined) throw new RangeError(`frame ${String(seq)} is not in the spool`);
    const buffer = Buffer.alloc(entry.length);
    for (let done = 0; done < entry.length;) {
      const count = readSync(this.#fd, buffer, done, entry.length - done, entry.position + done);
      if (count === 0) throw new Error('the spool file is shorter than expected');
      done += count;
    }
    return buffer.toString();
  }

  /** Forgets frames up to `throughSeq`. Late or repeated acknowledgements have no effect. */
  ack(throughSeq: number): void {
    const through = Math.min(throughSeq, this.#last);
    for (let seq = this.#acked + 1; seq <= through; seq++) {
      this.#memoryBytes -= this.#memory.get(seq)?.length ?? 0;
      this.#memory.delete(seq);
      this.#onDisk.delete(seq);
    }
    this.#acked = Math.max(this.#acked, through);
    if (this.#fd !== undefined && this.#onDisk.size === 0) {
      ftruncateSync(this.#fd, 0);
      this.#diskBytes = 0;
    }
  }

  /** Deletes the file. The spool cannot be used afterwards. */
  close(): void {
    if (this.#fd !== undefined) closeSync(this.#fd);
    this.#fd = undefined;
    this.#memory.clear();
    this.#onDisk.clear();
    rmSync(this.#file, { force: true });
  }

  /** Returns false if the disk cannot be used. The frame then stays in memory, over the limit. */
  #writeToDisk(seq: number, frame: Buffer): boolean {
    if (this.#diskFailed) return false;
    try {
      this.#fd ??= this.#open();
      for (let done = 0; done < frame.length;) {
        done += writeSync(this.#fd, frame, done, frame.length - done, this.#diskBytes + done);
      }
    } catch {
      this.#diskFailed = true;
      return false;
    }
    this.#onDisk.set(seq, { position: this.#diskBytes, length: frame.length });
    this.#diskBytes += frame.length;
    return true;
  }

  #open(): number {
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    return openSync(this.#file, 'w+', 0o600);
  }
}
