import {
  type FoundSkills,
  MAX_SKILL_BYTES,
  MAX_SKILL_FILES,
  type SkillGitOrigin,
  type SkillGitSource,
} from '@yoke/contracts';
import { getGitAccount, type NewSessionRepository, type TenantScope } from '@yoke/db';
import { findSkills, type FolderFile, readSkill, type ResolvedSettings } from '@yoke/domain';
import { GitHostError } from '@yoke/git-hosts';
import type { ApiConfig } from './config.ts';
import type { GitAccounts } from './git-accounts.ts';
import { apiErrorOf } from './git-errors.ts';
import { chooseRepository } from './git-repositories.ts';
import { ApiError } from './http/errors.ts';
import type { Action } from './http/tenant.ts';

/** Skills that are shown of one repository or upload. */
export const MAX_FOUND = 50;

type GitAccount = NonNullable<Awaited<ReturnType<typeof getGitAccount>>>;
/** A repository that the caller may read here, with the account to read it with. */
export interface SkillRepository extends Pick<NewSessionRepository, 'host' | 'fullName' | 'url'> {
  ref: string | null;
  path: string;
  account: GitAccount | null;
}

/** Checks in a transaction, by the rules for repositories of sessions. The host is asked after it. */
export async function chooseSkillRepository(
  call: Action,
  config: ApiConfig,
  settings: ResolvedSettings,
  { path, ...input }: SkillGitSource,
): Promise<SkillRepository> {
  const { host, fullName, url, accountId, requestedRef } = await chooseRepository(
    call,
    config,
    settings,
    input,
  );
  const account = accountId === null ? null : await getGitAccount(call.trx, call.ctx, accountId);
  return { host, fullName, url, ref: requestedRef, path, account: account ?? null };
}

const isSkillFile = ({ path }: FolderFile) => /(?:^|\/)SKILL\.md$/i.test(path);

/** The skills of a repository, by their `SKILL.md` alone. */
export async function lookForSkills(
  git: GitAccounts,
  tenant: TenantScope,
  repository: SkillRepository,
): Promise<FoundSkills> {
  const { fullName, ref, path } = repository;
  let count = 0;
  const { commit, files, truncated } = await reading(
    git.readFiles(tenant, repository, fullName, {
      ref,
      path,
      choose: (entries) => {
        const found = findSkills(entries).map(({ skillFile }) => skillFile);
        count = found.length;
        return found.slice(0, MAX_FOUND);
      },
      maxBytes: MAX_SKILL_BYTES,
    }),
  );
  const items = findSkills(files).map((entry) => {
    const { content: _content, ...found } = readSkill(entry, ({ content }) => content, {
      maxBytes: MAX_SKILL_BYTES,
      folderName: folderNameOf(repository),
    });
    return { ...found, path: [path, entry.path].filter((part) => part !== '').join('/'), content: null };
  });
  return { commit, items, truncated: truncated || count > MAX_FOUND };
}

/** Reads the one skill in a folder of a repository, with its files. */
export async function readRepositorySkill(
  git: GitAccounts,
  tenant: TenantScope,
  repository: SkillRepository,
  { commit: wanted, maxBytes }: { commit?: string | undefined; maxBytes: number },
) {
  const { host, fullName, url, ref, path, account } = repository;
  const { commit, files } = await reading(
    git.readFiles(tenant, repository, fullName, {
      ref: wanted ?? ref,
      path,
      choose: (entries) => {
        const [skill] = findSkills(entries).filter((entry) => entry.path === '');
        if (!skill) throw new GitHostError('no_access', 'there is no SKILL.md in this folder');
        // Too many are refused below, without reading them all.
        return [skill.skillFile, ...skill.files.slice(0, MAX_SKILL_FILES + 1)];
      },
      // The rules say it better, up to here.
      maxBytes: MAX_SKILL_BYTES * 2,
    }),
  );
  const [entry] = findSkills(files);
  if (!entry || !isSkillFile(entry.skillFile)) throw new Error('the chosen files have no skill');
  const found = readSkill(entry, ({ content }) => content, {
    maxBytes,
    folderName: folderNameOf(repository),
  });
  if (!found.content) throw new ApiError('validation_failed', found.problem ?? 'the skill cannot be used');
  const origin: SkillGitOrigin = {
    ...{ host, fullName, url, path, ref, commit },
    authenticated: account !== null,
  };
  return { content: found.content, origin: { kind: 'git' as const, ...origin } };
}

const folderNameOf = ({ path, fullName }: SkillRepository) =>
  (path === '' ? fullName : path).split('/').at(-1);

/** A folder that is not there is a mistake in the form, and nothing about the account. */
async function reading<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw apiErrorOf(error);
  }
}
