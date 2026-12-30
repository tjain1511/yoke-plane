import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { link, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const MachineRecord = z.object({
  machineKey: z.string(),
  profileId: z.string(),
  createdAt: z.iso.datetime(),
  runtime: z
    .object({
      pid: z.number().int().positive(),
      startTime: z.string(),
      /** Tells a repeated bootstrap from one with a new token. The token itself is not stored. */
      tokenHash: z.string(),
    })
    .nullable(),
  /** Paused without its runtime. Only with `pauseKeeps: 'disk'`. */
  paused: z.literal(true).optional(),
});
export type MachineRecord = z.infer<typeof MachineRecord>;

const PREFIX = 'machine-';
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/**
 * The index of local machines: one directory per machine, holding its record, log and working
 * directory. One file per machine lets several workers share the index without locking.
 */
export class MachineStore {
  readonly #baseDir: string;
  constructor(baseDir: string) {
    this.#baseDir = baseDir;
  }

  dir(machineKey: string): string {
    if (!/^[\w:-]{1,200}$/.test(machineKey)) throw new TypeError('invalid machine key');
    return join(this.#baseDir, PREFIX + encodeURIComponent(machineKey));
  }
  workdir = (machineKey: string): string => join(this.dir(machineKey), 'work');
  logFile = (machineKey: string): string => join(this.dir(machineKey), 'runtime.log');
  #file = (machineKey: string): string => join(this.dir(machineKey), 'machine.json');

  /** Keeps an existing record. */
  async add(record: MachineRecord): Promise<void> {
    await mkdir(this.workdir(record.machineKey), { recursive: true, mode: 0o700 });
    const temporary = `${this.#file(record.machineKey)}.${randomUUID()}`;
    await writeFile(temporary, JSON.stringify(record));
    try {
      await link(temporary, this.#file(record.machineKey));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {
      await rm(temporary, { force: true });
    }
  }

  read(machineKey: string): MachineRecord | null {
    try {
      return MachineRecord.parse(JSON.parse(readFileSync(this.#file(machineKey), 'utf8')));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  /** Synchronous, so nothing can come between starting a process and recording it. */
  update(record: MachineRecord): void {
    const temporary = `${this.#file(record.machineKey)}.${randomUUID()}`;
    writeFileSync(temporary, JSON.stringify(record));
    renameSync(temporary, this.#file(record.machineKey));
  }

  async remove(machineKey: string): Promise<void> {
    // The record goes last: until then an interrupted removal is still listed and can be repeated.
    await rm(this.workdir(machineKey), { recursive: true, force: true });
    await rm(this.dir(machineKey), { recursive: true, force: true });
  }

  /** Every machine directory, including one left without a record by a crash. */
  async *list(): AsyncGenerator<MachineRecord> {
    let names: string[];
    try {
      names = await readdir(this.#baseDir);
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
    for (const name of names.filter((entry) => entry.startsWith(PREFIX))) {
      const machineKey = decodeURIComponent(name.slice(PREFIX.length));
      const record = this.read(machineKey);
      if (record) {
        yield record;
        continue;
      }
      const createdAt = await stat(join(this.#baseDir, name)).then(
        (info) => info.mtime.toISOString(),
        () => null,
      );
      if (createdAt) yield { machineKey, profileId: '', createdAt, runtime: null };
    }
  }
}
