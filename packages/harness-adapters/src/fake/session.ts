import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const SessionFile = z.object({ facts: z.record(z.string(), z.string()) });

/**
 * The fake harness's own session, kept in a file on the machine as real harnesses do. It is gone
 * when the machine is replaced, which is what the restore tests rely on.
 */
export class FakeSession {
  readonly #file: string;
  readonly #facts: Map<string, string>;

  private constructor(file: string, facts: Map<string, string>) {
    this.#file = file;
    this.#facts = facts;
  }

  static async open(
    directory: string,
    id: string,
    restored: Readonly<Record<string, string>>,
  ): Promise<FakeSession> {
    const dir = join(directory, '.fake-harness');
    await mkdir(dir, { recursive: true });
    const file = join(dir, `session-${encodeURIComponent(id)}.json`);
    let own: Record<string, string> = {};
    try {
      own = SessionFile.parse(JSON.parse(await readFile(file, 'utf8'))).facts;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const session = new FakeSession(file, new Map([...Object.entries(restored), ...Object.entries(own)]));
    // The restore text arrives only once, so later turns need its facts from the file.
    if (Object.keys(restored).length > 0) await session.#save();
    return session;
  }

  recall(key: string): string | undefined {
    return this.#facts.get(key);
  }

  async remember(key: string, value: string): Promise<void> {
    this.#facts.set(key, value);
    await this.#save();
  }

  #save(): Promise<void> {
    return writeFile(this.#file, JSON.stringify({ facts: Object.fromEntries(this.#facts) }));
  }
}
