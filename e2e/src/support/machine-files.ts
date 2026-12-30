import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

/** The directory of the local provider, which e2e-harness.yaml shows to the tests read-only. */
const MACHINES = '/machines-shared';

/** Every file of one machine, by its path below the machine's directory. Its content may be binary. */
export async function machineFiles(machineKey: string): Promise<Map<string, string>> {
  const root = join(MACHINES, `machine-${encodeURIComponent(machineKey)}`);
  const files = new Map<string, string>();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    // The CLI may delete a file between the two calls.
    const content = await readFile(path, 'latin1').catch(() => undefined);
    if (content !== undefined) files.set(relative(root, path), content);
  }
  return files;
}

export const pathsContaining = (files: Map<string, string>, text: string): string[] =>
  [...files].flatMap(([path, content]) => (content.includes(text) ? [path] : []));
