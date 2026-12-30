import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A HOME for one run of a vendor's program. In the container /tmp is memory. */
export const makeHome = (directory = tmpdir()): Promise<string> => mkdtemp(join(directory, 'yoke-sign-in-'));

export const wipe = (home: string): Promise<void> =>
  rm(home, { recursive: true, force: true, maxRetries: 3 });
