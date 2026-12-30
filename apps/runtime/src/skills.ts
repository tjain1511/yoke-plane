import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { SkillPackage, type SkillResult, type TurnSkill } from '@yoke/contracts';
import type { Logger } from 'pino';
import { untilAborted } from './images.ts';

/** Null: no answer, because the connection was lost or took too long. It is asked again. */
export type SkillAnswer = SkillResult['result'] | null;

export interface SkillFetch {
  skills: readonly TurnSkill[];
  /** Where packages stay between turns, by what they contain. */
  directory: string;
  ask: (skillVersionId: string, offset: number) => Promise<SkillAnswer>;
  signal: AbortSignal;
  log: Logger;
  /** How long to go on without any answer. */
  patienceMs?: number;
}

/** What a person can read. Thrown when a skill cannot be had. */
export class SkillFetchError extends Error {
  override readonly name = 'SkillFetchError';
}

const PAUSE_MS = 250;
const digestOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/**
 * The skills of a turn, from the machine or else from the control plane. One that is gone there was removed
 * since the turn was sent, so the turn goes on without it. Packages that no skill of the turn has any more
 * are deleted.
 */
export async function fetchSkills(options: SkillFetch): Promise<SkillPackage[]> {
  const { skills, directory, log } = options;
  const wanted = new Set(skills.map(({ digest }) => `${digest}.json`));
  for (const file of await readdir(directory).catch(() => [])) {
    if (!wanted.has(file)) await rm(join(directory, file), { recursive: true, force: true });
  }
  if (skills.length > 0) await mkdir(directory, { recursive: true, mode: 0o700 });
  const packages: SkillPackage[] = [];
  for (const skill of skills) {
    const file = join(directory, `${skill.digest}.json`);
    // The agent can write here, so what is read counts only as long as it is still the same.
    const kept = await readFile(file).catch(() => undefined);
    let bytes: Uint8Array | undefined = kept && digestOf(kept) === skill.digest ? kept : undefined;
    if (!bytes) {
      bytes = await fetchSkill(skill, options);
      if (!bytes) {
        log.warn({ skill: skill.name }, 'a skill was removed before the turn could get it');
        continue;
      }
      await writeFile(`${file}.new`, bytes, { mode: 0o600 });
      await rename(`${file}.new`, file);
    }
    packages.push(SkillPackage.parse(JSON.parse(Buffer.from(bytes).toString('utf8'))));
  }
  return packages;
}

async function fetchSkill(
  { id, name, bytes, digest }: TurnSkill,
  { ask, signal, patienceMs = 60_000 }: SkillFetch,
): Promise<Uint8Array | undefined> {
  const parts: Buffer[] = [];
  let offset = 0;
  let lastAnswerAt = Date.now();
  while (offset < bytes) {
    signal.throwIfAborted();
    const answer = await untilAborted(ask(id, offset), signal);
    if (answer === null) {
      if (Date.now() - lastAnswerAt > patienceMs) {
        throw new SkillFetchError(`the skill ${name} could not be fetched: no answer`);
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
  if (digestOf(all) !== digest) throw new SkillFetchError(`the skill ${name} arrived damaged`);
  return all;
}
