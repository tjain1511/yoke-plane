import {
  type FoundSkill,
  MAX_SKILL_FILES,
  SkillContent,
  type SkillFile,
  SkillFilePath,
  SkillName,
  type SkillPackage,
  type SkillScope,
} from '@yoke/contracts';
import { type Actor, allows } from './permissions.ts';
import { parseSkillMarkdown } from './skill-markdown.ts';

export interface SkillOwner {
  /** Set for a personal skill. */
  ownerUserId: string | null;
  /** Set for a skill of one project. */
  projectId: string | null;
}

export const skillScope = ({ ownerUserId, projectId }: SkillOwner): SkillScope =>
  ownerUserId !== null ? 'personal' : projectId !== null ? 'project' : 'organization';

/** Whether the actor sees the skill at all. Projects have no members of their own. */
export const canSeeSkill = (actor: Actor, skill: SkillOwner): boolean =>
  allows(actor, 'skill.use') &&
  (skill.ownerUserId === null || skill.ownerUserId === actor.userId) &&
  (skill.projectId === null || actor.onlyProjectId === undefined || actor.onlyProjectId === skill.projectId);

/** Whether the actor may change the skill, or add one like it. */
export const canManageSkill = (actor: Actor, skill: SkillOwner): boolean =>
  skill.ownerUserId === null
    ? allows(actor, 'skill.manage_shared')
    : skill.ownerUserId === actor.userId && allows(actor, 'skill.manage_own');

/**
 * Whether a session can have the skill. A personal skill is for the sessions of its owner only: whoever
 * else could give it to a session would read it.
 */
export const skillFits = (skill: SkillOwner, session: { ownerUserId: string; projectId: string }): boolean =>
  (skill.ownerUserId === null || skill.ownerUserId === session.ownerUserId) &&
  (skill.projectId === null || skill.projectId === session.projectId);

/** A name that two of the skills have. The agent would find only one of them. */
export function repeatedSkillName(skills: readonly { name: string }[]): string | undefined {
  const names = new Set<string>();
  return skills.find(({ name }) => names.size === names.add(name).size)?.name;
}

/** The one form of a version that is stored, hashed and sent to machines. */
export const skillPackage = (name: string, content: SkillContent): Uint8Array =>
  new TextEncoder().encode(
    JSON.stringify({
      name,
      description: content.description,
      whenToUse: content.whenToUse,
      instructions: content.instructions,
      files: [...content.files]
        .sort((a, b) => (a.path < b.path ? -1 : 1))
        .map(({ path, executable, content }) => ({ path, executable, content })),
    } satisfies SkillPackage),
  );

const fileBytes = ({ content }: SkillFile): Uint8Array => Buffer.from(content, 'base64');

/** The text and all files, as people count them. */
export const skillBytes = ({ instructions, files }: SkillContent): number =>
  Buffer.byteLength(instructions) + files.reduce((sum, file) => sum + fileBytes(file).length, 0);

/** Files that are not text and may be in a skill all the same: pictures, documents and fonts. */
const BINARY = /\.(?:png|jpe?g|gif|webp|ico|pdf|docx|xlsx|pptx|odt|ods|odp|woff2?|ttf|otf)$/i;

/** Credentials that no text has by chance. */
export const CREDENTIAL = new RegExp(
  [
    '-----BEGIN [A-Z ]*PRIVATE KEY-----',
    String.raw`\bAKIA[A-Z0-9]{16}\b`,
    String.raw`\bgh[pousr]_[A-Za-z0-9]{36,}`,
    String.raw`\bgithub_pat_[A-Za-z0-9_]{40,}`,
    String.raw`\bglpat-[\w-]{20,}`,
    String.raw`\bsk-[A-Za-z0-9_-]{32,}`,
    String.raw`\bxox[abprs]-[A-Za-z0-9-]{20,}`,
    String.raw`\bAIza[\w-]{35}`,
  ].join('|'),
);

/** Why a skill cannot be stored, or null. Its parts have the right form already. */
export function skillProblem(content: SkillContent, maxBytes: number): string | null {
  const bytes = skillBytes(content);
  if (bytes > maxBytes) {
    return `The skill has ${kib(bytes)} KiB, and ${kib(maxBytes)} KiB are allowed.`;
  }
  const texts: [string, string][] = [
    ['The description', `${content.description}\n${content.whenToUse}`],
    ['The instructions', content.instructions],
  ];
  const paths = new Set<string>();
  for (const file of content.files) {
    // Not every file system tells upper and lower case apart.
    const path = file.path.toLowerCase();
    if (paths.has(path)) return `Two files are named ${file.path}.`;
    paths.add(path);
    if (!BINARY.test(file.path)) {
      const text = decodeText(fileBytes(file));
      if (text === null) return `${file.path} is neither text nor a picture, a document or a font.`;
      texts.push([file.path, text]);
    }
  }
  for (const path of paths) {
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
      if (paths.has(path.slice(0, end))) return `${path.slice(0, end)} is a file and a folder.`;
    }
  }
  const leak = texts.find(([, text]) => CREDENTIAL.test(text));
  // Skills are read by every agent that gets them, and are not kept like secrets.
  return leak ? `${leak[0]} has what looks like a credential. Use a secret of the session instead.` : null;
}

const kib = (bytes: number) => Math.ceil(bytes / 1024).toLocaleString('en');

export function decodeText(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text.includes('\0') ? null : text;
  } catch {
    return null;
  }
}

/** A file of a folder that may have skills. */
export interface FolderFile {
  /** From the folder, with `/`. */
  path: string;
  executable: boolean;
}

/** A folder with a `SKILL.md`, and what belongs to it. */
export interface SkillFolderEntry<File extends FolderFile> {
  /** Empty when the whole folder is one skill. */
  path: string;
  skillFile: File;
  files: File[];
  /** Files that the platform leaves out because of their names. */
  left: string[];
}

/** Left behind by systems and editors. Nobody misses it. */
export const LITTER = /(?:^|\/)(?:\.git|\.DS_Store|__MACOSX|Thumbs\.db|node_modules|__pycache__)(?:\/|$)/;

/** Finds the skills of a folder: one directly in it, or any number further down, but none inside another. */
export function findSkills<File extends FolderFile>(files: readonly File[]): SkillFolderEntry<File>[] {
  const kept = files.filter(({ path }) => !LITTER.test(path));
  const roots = kept
    .filter(({ path }) => /(?:^|\/)SKILL\.md$/i.test(path))
    .sort((a, b) => a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
  const found: SkillFolderEntry<File>[] = [];
  for (const skillFile of roots) {
    const prefix = skillFile.path.slice(0, -'SKILL.md'.length);
    if (found.some(({ path }) => path === '' || prefix.startsWith(`${path}/`))) continue;
    const own = kept.filter((file) => file !== skillFile && file.path.startsWith(prefix));
    const named = own.map((file) => ({ file, path: file.path.slice(prefix.length) }));
    found.push({
      path: prefix.slice(0, -1),
      skillFile,
      files: named.filter(({ path }) => SkillFilePath.safeParse(path).success).map(({ file }) => file),
      left: named.filter(({ path }) => !SkillFilePath.safeParse(path).success).map(({ path }) => path),
    });
  }
  return found.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** Makes a skill of a folder that `findSkills` found, with everything the platform would refuse named. */
export function readSkill<File extends FolderFile>(
  entry: SkillFolderEntry<File>,
  contentOf: (file: File) => Uint8Array,
  { maxBytes, folderName }: { maxBytes: number; folderName?: string | undefined },
): FoundSkill {
  const markdown = decodeText(contentOf(entry.skillFile));
  const parsed = parseSkillMarkdown(markdown ?? '');
  const folder = entry.path === '' ? folderName : entry.path.split('/').at(-1);
  const name = parsed.name ?? skillNameFrom(folder ?? '');
  const found = {
    path: entry.path,
    name,
    description: parsed.description,
    ignored: [...parsed.ignored, ...entry.left],
  };
  const refuse = (problem: string): FoundSkill => ({ ...found, content: null, addable: false, problem });
  if (markdown === null) return refuse('Its SKILL.md is not text in UTF-8.');
  if (entry.files.length > MAX_SKILL_FILES)
    return refuse(`It has more than ${String(MAX_SKILL_FILES)} files.`);
  const prefix = entry.path === '' ? 0 : entry.path.length + 1;
  const content = SkillContent.safeParse({
    description: parsed.description,
    whenToUse: parsed.whenToUse,
    instructions: parsed.instructions,
    files: entry.files.map((file) => ({
      path: file.path.slice(prefix),
      executable: file.executable,
      content: Buffer.from(contentOf(file)).toString('base64'),
    })),
  });
  if (!content.success) return refuse(describe(content.error.issues[0]));
  const problem =
    skillProblem(content.data, maxBytes) ??
    (SkillName.safeParse(name).success ? null : 'Its name is not one that every harness accepts.');
  // With a wrong name it can still be added, under another one.
  return problem !== null && SkillName.safeParse(name).success
    ? refuse(problem)
    : { ...found, content: content.data, addable: true, problem };
}

function describe(issue: { path: PropertyKey[]; message: string } | undefined): string {
  const field = String(issue?.path[0] ?? '');
  if (field === 'description') return 'It has no description of at most 1,024 characters.';
  if (field === 'whenToUse') return 'What it says about when to use it is too long.';
  if (field === 'instructions') return 'It has no instructions, or more than 40,000 characters.';
  return `One of its files cannot be used: ${issue?.message ?? 'unknown reason'}.`;
}

/** The nearest name that is allowed. */
export const skillNameFrom = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 64)
    .replace(/^-+|-+$/g, '');
