import type { PluginOrigin, SkillFile, SkillOrigin, SkillScope, SkillView } from '@yoke/contracts';

export const SCOPE_NAMES: Record<SkillScope, string> = {
  organization: 'Shared',
  project: 'Project',
  personal: 'Personal',
};

const bytesFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
export const sizeText = (bytes: number): string =>
  bytes < 1024
    ? `${String(bytes)} B`
    : bytes < 1024 * 1024
      ? `${bytesFormat.format(bytes / 1024)} KiB`
      : `${bytesFormat.format(bytes / 1024 / 1024)} MiB`;

export function originText(origin: SkillOrigin | PluginOrigin): string {
  if (origin.kind === 'written') return 'Written here';
  if (origin.kind === 'upload') return 'Uploaded';
  const { fullName, path, commit } = origin;
  return `${fullName}${path === '' ? '' : `/${path}`} at ${commit.slice(0, 7)}`;
}

export const filesText = (count: number): string =>
  count === 0 ? 'Instructions only' : `Instructions and ${String(count)} ${count === 1 ? 'file' : 'files'}`;

/** Whether a session of the project can have it. */
export const fitsProject = (
  { scope, projectId: own }: Pick<SkillView, 'scope' | 'projectId'>,
  projectId: string | undefined,
): boolean => scope !== 'project' || own === projectId;

/** What a new session in the project has when nobody chooses, of skills or plugins. The API decides the same way. */
export const defaultSkills = (
  skills: readonly Pick<SkillView, 'id' | 'onByDefault' | 'status' | 'scope' | 'projectId'>[],
  projectId: string | undefined,
): string[] =>
  skills
    .filter((skill) => skill.onByDefault && skill.status === 'active' && fitsProject(skill, projectId))
    .map(({ id }) => id);

/** A name that the rules accept, from one that a person or a file has. */
export const nameFrom = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 64)
    .replace(/^-+|-+$/g, '');

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let at = 0; at < bytes.length; at += step) {
    binary += String.fromCharCode(...bytes.subarray(at, at + step));
  }
  return btoa(binary);
}

export const bytesOf = ({ content }: Pick<SkillFile, 'content'>): Uint8Array =>
  Uint8Array.from(atob(content), (character) => character.charCodeAt(0));

/** The text of a file, or null for one that is no text. */
export function textOf(file: Pick<SkillFile, 'content'>): string | null {
  const bytes = bytesOf(file);
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

const isScript = (bytes: Uint8Array) => bytes[0] === 0x23 && bytes[1] === 0x21;

/** Files as the API takes them. A browser does not say which can be run; a script says it itself. */
export const readFiles = (files: Iterable<File>) =>
  Promise.all(
    [...files].map(async (file) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return {
        path: file.webkitRelativePath || file.name,
        executable: isScript(bytes),
        content: toBase64(bytes),
      };
    }),
  );
