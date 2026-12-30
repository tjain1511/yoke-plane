import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { TurnContext } from '../adapter.ts';

export interface HomeFile {
  /** Relative to the harness home. */
  path: string;
  content: string;
}

/**
 * The HOME of a session's harness. It is inside a directory of the session, so configuration and
 * history never reach another session.
 */
export const harnessHome = (
  { workdir, stateDir = workdir }: Pick<TurnContext, 'workdir' | 'stateDir'>,
  kind: string,
): string => join(stateDir, '.yoke', 'harness', kind);

/** Files are readable by their owner only. */
export async function writeHomeFiles(home: string, files: readonly HomeFile[]): Promise<void> {
  await mkdir(home, { recursive: true, mode: 0o700 });
  for (const { path, content } of files) {
    const target = join(home, path);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    // `mode` only applies to a new file.
    await rm(target, { force: true });
    await writeFile(target, content, { mode: 0o600 });
  }
}

export async function removeHomeFiles(home: string, files: readonly Pick<HomeFile, 'path'>[]): Promise<void> {
  await Promise.all(files.map(({ path }) => rm(join(home, path), { force: true })));
}
