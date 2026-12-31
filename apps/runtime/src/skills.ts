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
}
export type SkillFetch = Fetch & { skills: readonly TurnSkill[] };
export type PluginFetch = Fetch & { plugins: readonly TurnPlugin[] };

/** What a person can read. Thrown when a skill or a plugin cannot be had. */
export class SkillFetchError extends Error {
  override readonly name = 'SkillFetchError';
}

const PAUSE_MS = 250;
const digestOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export const fetchSkills = async ({ skills, ...options }: SkillFetch): Promise<SkillPackage[]> =>
  (await fetchPackages('skill', skills, options)).map(({ content }) => SkillPackage.parse(content));

/** The same for plugins, without the hooks and servers that the settings do not let run. */
export const fetchPlugins = async ({ plugins, ...options }: PluginFetch): Promise<PluginPackage[]> =>
  (await fetchPackages('plugin', plugins, options)).map(({ wanted, content }) => ({
    ...PluginPackage.parse(content),
    ...(!wanted.hooks && { hooks: [] }),
    ...(!wanted.servers && { servers: [] }),
  }));

/**
 * The packages of a turn, from the machine or else from the control plane. One that is gone there was removed
 * since the turn was sent, so the turn goes on without it. Packages that are not of the turn any more are
 * deleted.
 */
async function fetchPackages<T extends Wanted>(
  what: 'skill' | 'plugin',
  all: readonly T[],
  options: Fetch,
): Promise<{ wanted: T; content: unknown }[]> {
  const { directory, log } = options;
  const files = new Set(all.map(({ digest }) => `${digest}.json`));
  for (const file of await readdir(directory).catch(() => [])) {
    if (!files.has(file)) await rm(join(directory, file), { recursive: true, force: true });
  }
  if (all.length > 0) await mkdir(directory, { recursive: true, mode: 0o700 });
  const packages: { wanted: T; content: unknown }[] = [];
  for (const wanted of all) {
    const file = join(directory, `${wanted.digest}.json`);
    // The agent can write here, so what is read counts only as long as it is still the same.
    const kept = await readFile(file).catch(() => undefined);
    let bytes: Uint8Array | undefined = kept && digestOf(kept) === wanted.digest ? kept : undefined;
    if (!bytes) {
      bytes = await fetchPackage(what, wanted, options);
      if (!bytes) {
        log.warn({ [what]: wanted.name }, `a ${what} was removed before the turn could get it`);
        continue;
      }
      await writeFile(`${file}.new`, bytes, { mode: 0o600 });
      await rename(`${file}.new`, file);
    }
    packages.push({ wanted, content: JSON.parse(Buffer.from(bytes).toString('utf8')) });
  }
  return packages;
}

async function fetchPackage(
  what: 'skill' | 'plugin',
  { id, name, bytes, digest }: Wanted,
  { ask, signal, patienceMs = 60_000 }: Fetch,
): Promise<Uint8Array | undefined> {
  const parts: Buffer[] = [];
  let offset = 0;
  let lastAnswerAt = Date.now();
  while (offset < bytes) {
    signal.throwIfAborted();
    const answer = await untilAborted(ask(id, offset), signal);
    if (answer === null) {
      if (Date.now() - lastAnswerAt > patienceMs) {
        throw new SkillFetchError(`the ${what} ${name} could not be fetched: no answer`);
      }
      await sleep(PAUSE_MS, undefined, { signal });
      continue;
    }
    if (!answer.ok) return undefined;
    const part = Buffer.from(answer.data, 'base64');
    if (part.length === 0) break;
    parts.push(part);
    offset += part.length;
    lastAnswerAt = Date.now();
  }
  const all = Buffer.concat(parts);
  if (digestOf(all) !== digest) throw new SkillFetchError(`the ${what} ${name} arrived damaged`);
  return all;
}
