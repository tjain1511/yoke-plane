import { chmod, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** Deletes a directory, also when somebody made parts of it read-only, from which nothing can be deleted. */
export async function removeTree(directory: string): Promise<void> {
  const open = async (path: string): Promise<void> => {
    await chmod(path, 0o700);
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isDirectory()) await open(join(path, entry.name));
    }
  };
  await open(directory).catch(() => undefined);
  await rm(directory, { recursive: true, force: true });
}
