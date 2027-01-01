import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  PluginPackage,
  SkillPackage,
  type SkillResult,
  type TurnPlugin,
  type TurnSkill,
} from '@yoke/contracts';
import type { Logger } from 'pino';
import { untilAborted } from './images.ts';

/** Null: no answer, because the connection was lost or took too long. It is asked again. */
export type SkillAnswer = SkillResult['result'] | null;

/** What a skill and a plugin of a turn have in common. */
type Wanted = Pick<TurnSkill, 'id' | 'name' | 'digest' | 'bytes'>;

interface Fetch {
  /** Where packages stay between turns, by what they contain. */
  directory: string;
  ask: (versionId: string, offset: number) => Promise<SkillAnswer>;
  signal: AbortSignal;
  log: Logger;
  /** How long to go on without any answer. */
  patienceMs?: number;
  /** Shared by everything that one turn fetches, so that it waits for a silent control plane only once. */
  silence?: { over: boolean };
}
/** Those that are here, and why the others are not. */
export interface Fetched<T> {
  packages: T[];
  missing: { id: string; name: string; reason: string }[];
}
export type SkillFetch = Fetch & { skills: readonly TurnSkill[] };
export type PluginFetch = Fetch & { plugins: readonly TurnPlugin[] };

/** Goes after the name of a skill or plugin that cannot be had. */
class SkillFetchError extends Error {
  override readonly name = 'SkillFetchError';
}

const PAUSE_MS = 250;
const digestOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export const fetchSkills = ({ skills, ...options }: SkillFetch): Promise<Fetched<SkillPackage>> =>
  fetchPackages('skill', skills, options, (_wanted, content) => SkillPackage.parse(content));

/** The same for plugins, without the hooks and servers that the settings do not let run. */
export const fetchPlugins = ({ plugins, ...options }: PluginFetch): Promise<Fetched<PluginPackage>> =>
  fetchPackages('plugin', plugins, options, (wanted, content) => ({
    ...PluginPackage.parse(content),
    ...(!wanted.hooks && { hooks: [] }),
    ...(!wanted.servers && { servers: [] }),
  }));

/**
 * The packages of a turn, from the machine or else from the control plane. One that cannot be had stops
 * nothing: the turn goes on without it. Packages that are not of the turn any more are deleted. Rejects only
 * with the reason of the signal.
 */
async function fetchPackages<T extends Wanted, P>(
  what: 'skill' | 'plugin',
  all: readonly T[],
  options: Fetch,
  open: (wanted: T, content: unknown) => P,
): Promise<Fetched<P>> {
  const { directory, signal, log } = options;
  const files = new Set(all.map(({ digest }) => `${digest}.json`));
  for (const file of await readdir(directory).catch(() => [])) {
    if (!files.has(file)) await rm(join(directory, file), { recursive: true, force: true });
  }
  const fetched: Fetched<P> = { packages: [], missing: [] };
  for (const wanted of all) {
    try {
      fetched.packages.push(open(wanted, await contentOf(wanted, options)));
    } catch (error) {
      signal.throwIfAborted();
      const { id, name } = wanted;
      log.warn({ err: error, [what]: name }, `the turn goes on without a ${what}`);
      const known = error instanceof SkillFetchError;
      const reason = known ? error.message : 'it could not be stored on the machine';
      fetched.missing.push({ id, name, reason });
    }
  }
  return fetched;
}

async function contentOf(wanted: Wanted, options: Fetch): Promise<unknown> {
  const { directory } = options;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, `${wanted.digest}.json`);
  // The agent can write here, so what is read counts only as long as it is still the same.
  const kept = await readFile(file).catch(() => undefined);
  let bytes: Uint8Array | undefined = kept && digestOf(kept) === wanted.digest ? kept : undefined;
  if (!bytes) {
    bytes = await fetchPackage(wanted, options);
    await writeFile(`${file}.new`, bytes, { mode: 0o600 });
    await rename(`${file}.new`, file);
  }
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
}

async function fetchPackage(
  { id, bytes, digest }: Wanted,
  { ask, signal, patienceMs = 60_000, silence = { over: false } }: Fetch,
): Promise<Uint8Array> {
  const noAnswer = () => new SkillFetchError('it could not be fetched: no answer');
  if (silence.over) throw noAnswer();
  const parts: Buffer[] = [];
  let offset = 0;
  let lastAnswerAt = Date.now();
  while (offset < bytes) {
    signal.throwIfAborted();
    const answer = await untilAborted(ask(id, offset), signal);
    if (answer === null) {
      if (Date.now() - lastAnswerAt > patienceMs) {
        silence.over = true;
        throw noAnswer();
      }
      await sleep(PAUSE_MS, undefined, { signal });
      continue;
    }
    if (!answer.ok) throw new SkillFetchError('it was removed before the turn could get it');
    const part = Buffer.from(answer.data, 'base64');
    if (part.length === 0) break;
    parts.push(part);
    offset += part.length;
    lastAnswerAt = Date.now();
  }
  const all = Buffer.concat(parts);
  if (digestOf(all) !== digest) throw new SkillFetchError('it arrived damaged');
  return all;
}
