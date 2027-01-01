import { createHash } from 'node:crypto';
import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { TurnConnector } from '@yoke/contracts';
import { z } from 'zod';
import type { HarnessPlace } from '../adapter.ts';
import { harnessHome, removeHomeFiles, writeHomeFiles } from '../cli/home.ts';
import { readObject } from '../cli/machine-servers.ts';
import { ownDirectory } from './own-servers.ts';
import { asCredentials, type Credentials, CREDENTIALS_FILE, parseEntry, parseKept } from './server-entry.ts';

/**
 * The sign-ins that a turn of Codex has. Its configuration is not the one of people, so neither is its file with
 * credentials: it has copies of theirs for the servers that the turn uses, and what was delivered for connectors.
 * A link in place of the file does not work. Codex would renew an access and then fail to keep it.
 */

const TURN_FILE = `.codex/${CREDENTIALS_FILE}`;
/** In the home of the harness: a digest of each copy as it was made, by its key. */
const LENT = 'yoke-lent.json';
const Lent = z.record(z.string(), z.string());
const MAX_FILE = 1024 * 1024;

const digest = (entry: unknown): string => createHash('sha256').update(JSON.stringify(entry)).digest('hex');
const read = async (directory: string, file: string): Promise<Credentials> =>
  asCredentials(await readObject(join(directory, file), MAX_FILE));
const readLent = async (home: string) => Lent.safeParse(await readObject(join(home, LENT), MAX_FILE)).data;

/** At once, because the CLI may read it at any time. */
async function replace(directory: string, file: string, content: Credentials): Promise<void> {
  const temporary = `${file}.yoke`;
  await writeHomeFiles(directory, [{ path: temporary, content: JSON.stringify(content) }]);
  await rename(join(directory, temporary), join(directory, file));
}

const entriesOf = (connectors: readonly TurnConnector[]): Credentials =>
  Object.fromEntries(
    connectors.flatMap(({ credential }) => {
      if (credential === null) return [];
      const { key, entry } = parseKept(credential);
      return [[key, entry]];
    }),
  );

/** For a turn: the sign-ins of people to the servers with these names, and the access to these connectors. */
export async function lend(
  place: HarnessPlace,
  names: readonly string[],
  connectors: readonly TurnConnector[],
): Promise<void> {
  const home = harnessHome(place, 'codex');
  const copies = Object.entries(await read(ownDirectory(place), CREDENTIALS_FILE)).filter(([, entry]) =>
    names.includes(parseEntry(entry)?.server_name ?? ''),
  );
  // Written first: after a crash in between, what may be there is still known.
  const lent = Object.fromEntries(copies.map(([key, entry]) => [key, digest(entry)]));
  await writeHomeFiles(home, [{ path: LENT, content: JSON.stringify(lent) }]);
  await replace(home, TURN_FILE, { ...Object.fromEntries(copies), ...entriesOf(connectors) });
}

/** While the turn runs. Leaves the copies as Codex has them now. */
export async function deliver(place: HarnessPlace, connectors: readonly TurnConnector[]): Promise<void> {
  const home = harnessHome(place, 'codex');
  const lent = (await readLent(home)) ?? {};
  const copies = Object.entries(await read(home, TURN_FILE)).filter(([key]) => key in lent);
  await replace(home, TURN_FILE, { ...Object.fromEntries(copies), ...entriesOf(connectors) });
}

/**
 * After a turn. A copy that Codex has renewed takes the place of the original, which is of no more use then. Not
 * when somebody signed in again meanwhile.
 */
export async function giveBack(place: HarnessPlace): Promise<void> {
  const home = harnessHome(place, 'codex');
  const lent = await readLent(home);
  if (lent) {
    const [now, own] = [await read(home, TURN_FILE), await read(ownDirectory(place), CREDENTIALS_FILE)];
    const renewed = Object.entries(lent).filter(
      ([key, before]) =>
        now[key] !== undefined && digest(now[key]) !== before && key in own && digest(own[key]) === before,
    );
    if (renewed.length > 0) {
      const changes = Object.fromEntries(renewed.map(([key]) => [key, now[key]]));
      await replace(ownDirectory(place), CREDENTIALS_FILE, { ...own, ...changes });
    }
  }
  await removeHomeFiles(home, [{ path: TURN_FILE }, { path: LENT }]);
}
