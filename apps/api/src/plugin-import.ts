import { createHash } from 'node:crypto';
import {
  type FoundPlugins,
  MAX_PLUGIN_BYTES,
  type PluginContents,
  type PluginOrigin,
  type PluginPackage,
  type PluginUpload,
} from '@yoke/contracts';
import type { TenantScope } from '@yoke/db';
import { type PluginSourceFile, readPlugins } from '@yoke/domain';
import type { GitAccounts } from './git-accounts.ts';
import { apiErrorOf } from './git-errors.ts';
import { ApiError } from './http/errors.ts';
import { pluginSupport } from './plugins.ts';
import type { SkillRepository } from './skill-import.ts';
import { readZip, type ZipEntry, ZipError } from './zip.ts';

/** A repository with several plugins has more than one of them could. */
const LIMITS = { maxEntries: 50_000, maxBytes: MAX_PLUGIN_BYTES * 4 };

const sha256 = (content: Uint8Array | string): string => createHash('sha256').update(content).digest('hex');

export interface ReadPlugin {
  package: PluginPackage;
  contents: PluginContents;
  origin: PluginOrigin;
}

function unzip(bytes: Uint8Array): ZipEntry[] {
  try {
    return readZip(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), LIMITS);
  } catch (error) {
    if (error instanceof ZipError) throw new ApiError('validation_failed', error.message);
    throw error;
  }
}

/** Without the one folder that everything is in, as programs and hosts pack a folder. */
function withoutFolder(files: readonly PluginSourceFile[]): { files: PluginSourceFile[]; folder?: string } {
  const [folder = ''] = files[0]?.path.split('/') ?? [];
  if (!files.every(({ path }) => path.startsWith(`${folder}/`))) return { files: [...files] };
  return {
    files: files.map((file) => ({ ...file, path: file.path.slice(folder.length + 1) })),
    folder,
  };
}

interface Folder {
  files: PluginSourceFile[];
  folderName?: string | undefined;
}

/** What somebody sent from their computer. */
function uploaded({ zip, files = [] }: PluginUpload): Folder {
  const entries =
    zip === undefined
      ? files.map(({ content, ...file }) => ({ ...file, content: Buffer.from(content, 'base64') }))
      : unzip(Buffer.from(zip, 'base64'));
  const { files: inner, folder } = withoutFolder(entries);
  // A folder that is itself a part, such as `skills`, says something.
  return folder === undefined || /^(?:\..*|skills|commands|agents|hooks)$/.test(folder)
    ? { files: entries }
    : { files: inner, folderName: folder };
}

/** All files of a commit. */
async function repositoryFolder(
  git: GitAccounts,
  tenant: TenantScope,
  repository: SkillRepository,
  ref: string | null,
): Promise<Folder & { commit: string }> {
  const { fullName } = repository;
  const { commit, zip } = await git.readArchive(tenant, repository, fullName, ref).catch((error: unknown) => {
    throw apiErrorOf(error);
  });
  return { commit, files: withoutFolder(unzip(zip)).files, folderName: fullName.split('/').at(-1) };
}

/**
 * The plugins of a folder and below. All of the repository is looked at, because the marketplace file at its
 * root can say what the plugins consist of. Every path is from there.
 */
function pluginsIn({ files, folderName }: Folder, path: string, maxBytes: number) {
  const options = { maxBytes, hash: sha256, folderName };
  const all = readPlugins(files, options);
  const prefix = `${path}/`;
  if (path === '') return all;
  const listed = all.items.filter(({ found }) => found.path === path || found.path.startsWith(prefix));
  if (listed.length > 0) return { ...all, items: listed };
  const below = files
    .filter((file) => file.path.startsWith(prefix))
    .map((file) => ({ ...file, path: file.path.slice(prefix.length) }));
  const { items, truncated } = readPlugins(below, { ...options, folderName: path.split('/').at(-1) });
  return {
    truncated,
    items: items.map((item) => ({
      ...item,
      found: { ...item.found, path: [path, item.found.path].filter((part) => part !== '').join('/') },
    })),
  };
}

function look(folder: Folder, path: string, commit: string | null, maxBytes: number): FoundPlugins {
  const { items, truncated } = pluginsIn(folder, path, maxBytes);
  if (items.length === 0) {
    throw new ApiError(
      'validation_failed',
      'there is no plugin in here: no .claude-plugin/plugin.json, and no folder skills, commands, agents or hooks',
    );
  }
  return { commit, items: items.map(({ found }) => found), truncated, harnesses: pluginSupport() };
}

function readOne(folder: Folder, path: string, maxBytes: number): Omit<ReadPlugin, 'origin'> {
  const item = pluginsIn(folder, path, maxBytes).items.find(
    ({ found }) => found.path === path && !found.elsewhere,
  );
  if (!item) throw new ApiError('validation_failed', 'there is no plugin in this folder');
  const { problem, contents } = item.found;
  if (!item.package || !contents) {
    throw new ApiError('validation_failed', problem ?? 'the plugin cannot be used');
  }
  return { package: item.package, contents };
}

/** The plugins of a repository, for a person to look at. Nothing is stored. */
export async function lookForPlugins(
  git: GitAccounts,
  tenant: TenantScope,
  repository: SkillRepository,
  maxBytes: number,
): Promise<FoundPlugins> {
  const folder = await repositoryFolder(git, tenant, repository, repository.ref);
  return look(folder, repository.path, folder.commit, maxBytes);
}
export const lookAtUpload = (upload: PluginUpload, maxBytes: number): FoundPlugins =>
  look(uploaded(upload), '', null, maxBytes);

/** Reads the one plugin in a folder of a repository, with everything. */
export async function readRepositoryPlugin(
  git: GitAccounts,
  tenant: TenantScope,
  repository: SkillRepository,
  { commit: wanted, maxBytes }: { commit?: string | undefined; maxBytes: number },
): Promise<ReadPlugin> {
  const { host, fullName, url, ref, path, account } = repository;
  const folder = await repositoryFolder(git, tenant, repository, wanted ?? ref);
  const { commit } = folder;
  return {
    ...readOne(folder, path, maxBytes),
    origin: { kind: 'git', host, fullName, url, path, ref, commit, authenticated: account !== null },
  };
}

export const readUploadedPlugin = (upload: PluginUpload, path: string, maxBytes: number): ReadPlugin => ({
  ...readOne(uploaded(upload), path, maxBytes),
  origin: { kind: 'upload' },
});
