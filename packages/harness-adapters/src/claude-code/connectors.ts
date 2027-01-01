import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { TurnConnector } from '@yoke/contracts';
import { z } from 'zod';
import type { HarnessPlace } from '../adapter.ts';
import { harnessHome, writeHomeFiles } from '../cli/home.ts';
import { readObject } from '../cli/machine-servers.ts';
import { Credentials, CREDENTIALS_FILE, parseKept } from './server-entry.ts';

/** In the home of the harness: the keys of what was put into the CLI's file with credentials. */
const DELIVERED = 'yoke-connectors.json';
const Delivered = z.array(z.string());
const MAX_FILE = 1024 * 1024;

/**
 * Puts the access to these connectors, and to no others, where the CLI looks for it. What people signed in
 * to themselves stays, except for the same server under the same name. Without any, all of it is taken away.
 */
export async function deliver(place: HarnessPlace, connectors: readonly TurnConnector[]): Promise<void> {
  const home = harnessHome(place, 'claude-code');
  const directory = join(home, '.claude');
  const before = Delivered.safeParse(await readObject(join(home, DELIVERED), MAX_FILE)).data ?? [];
  const added = connectors.flatMap(({ credential }) => (credential === null ? [] : [parseKept(credential)]));
  if (before.length === 0 && added.length === 0) return;
  // Written first: after a crash in between, what may be there is still known.
  const keys = [...new Set([...before, ...added.map(({ key }) => key)])];
  await writeHomeFiles(home, [{ path: DELIVERED, content: JSON.stringify(keys) }]);
  const file =
    Credentials.safeParse(await readObject(join(directory, CREDENTIALS_FILE), MAX_FILE)).data ?? {};
  const others = Object.entries(file.mcpOAuth ?? {}).filter(([key]) => !keys.includes(key));
  const mcpOAuth = {
    ...Object.fromEntries(others),
    ...Object.fromEntries(added.map(({ key, entry }) => [key, entry])),
  };
  const temporary = `${CREDENTIALS_FILE}.yoke`;
  await writeHomeFiles(directory, [{ path: temporary, content: JSON.stringify({ ...file, mcpOAuth }) }]);
  // At once, because the CLI may read it while the turn runs.
  await rename(join(directory, temporary), join(directory, CREDENTIALS_FILE));
  if (added.length < keys.length) {
    const left = JSON.stringify(added.map(({ key }) => key));
    await writeHomeFiles(home, [{ path: DELIVERED, content: left }]);
  }
}
