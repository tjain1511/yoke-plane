import { z } from 'zod';
import { Id, Timestamp, UserRef } from './common.ts';
import { GitHostKind, GitRef } from './git.ts';

/**
 * Skills (ADR 0041): instructions with a name, and files that belong to them, which every harness reads in
 * its own way. The text is a `SKILL.md` without its front matter; the platform writes that part itself.
 */

/** What no setting can exceed: the text and all files of one skill together. The table knows it too. */
export const MAX_SKILL_BYTES = 4 * 1024 * 1024;
export const MAX_SKILL_FILES = 64;
/** In bytes. Harnesses read a file in parts beyond about this. */
export const MAX_SKILL_INSTRUCTIONS = 40_000;
/** How many skills one session can have. Each costs the model a line of every conversation. */
export const MAX_SESSION_SKILLS = 50;

/** Also the name of its folder on the machine. Never changes. */
export const SkillName = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/, {
    error: 'use 1 to 64 lower-case letters, digits and inner hyphens',
  })
  // Claude Code keeps these for itself.
  .refine((name) => name !== 'synced' && !name.startsWith('anthropic-skills'), { error: 'is reserved' });

/** One folder or file name. None starts with a dot, so nothing is hidden and nothing leads out. */
const PATH_PART = '[A-Za-z0-9_@+(][A-Za-z0-9_@+(). -]{0,99}';
export const SkillFilePath = z
  .string()
  .max(200)
  .regex(new RegExp(`^${PATH_PART}(?:/${PATH_PART}){0,7}$`), {
    error: 'use letters, digits, spaces and . _ - @ + ( ), without names that begin with a dot',
  })
  .refine((path) => !/(?:^|\/)skill\.md$/i.test(path), {
    error: 'the instructions are not a file, and a skill has none inside',
  });

export const SkillFile = z.object({
  path: SkillFilePath,
  /** Whether the agent can run it by its path. It then asks for that like for every command. */
  executable: z.boolean().default(false),
  /** In base64, because a template can be a picture or a document. */
  content: z.base64().max(Math.ceil(MAX_SKILL_BYTES / 3) * 4),
});
export type SkillFile = z.infer<typeof SkillFile>;

const oneLine = (text: string) => !/[\r\n]/.test(text);
/** Everything that a version consists of. The domain checks the files against each other and the limits. */
export const SkillContent = z.object({
  /** What it does, in a line. The agent sees this of every skill, and the rest once it uses one. */
  description: z.string().trim().min(1).max(1024).refine(oneLine, { error: 'must be one line' }),
  /** When the agent should use it. Shown to it after the description. */
  whenToUse: z.string().trim().max(500).refine(oneLine, { error: 'must be one line' }).default(''),
  /** Markdown. */
  instructions: z.string().trim().min(1).max(MAX_SKILL_INSTRUCTIONS),
  files: z.array(SkillFile).max(MAX_SKILL_FILES).default([]),
});
export type SkillContent = z.infer<typeof SkillContent>;

/** `organization`: every member. `project`: every member, in sessions of one project. `personal`: its owner. */
export const SkillScope = z.enum(['organization', 'project', 'personal']);
export type SkillScope = z.infer<typeof SkillScope>;

/** A disabled skill stays in the sessions that have it, but no turn gets it. */
export const SkillStatus = z.enum(['active', 'disabled']);
export type SkillStatus = z.infer<typeof SkillStatus>;

/** Where skills may come from. */
export const SkillSourceKind = z.enum(['written', 'upload', 'git']);
export type SkillSourceKind = z.infer<typeof SkillSourceKind>;

/** A folder of a repository. Empty for its root. */
export const SkillFolder = z
  .string()
  .max(300)
  .transform((path) => path.replace(/^\/+|\/+$/g, ''))
  .refine((path) => path === '' || path.split('/').every((part) => part !== '' && !/^\.{1,2}$/.test(part)), {
    error: 'must be a folder of the repository, like skills/review',
  })
  .refine((path) => !/[\p{Cc}\\]/u.test(path), { error: 'has a character that no folder can have' });

/** Where a version was read, exactly. */
export const SkillGitOrigin = z.object({
  host: GitHostKind,
  fullName: z.string(),
  /** The page of the repository. */
  url: z.string(),
  path: z.string(),
  /** What was asked for. Null: the default branch. */
  ref: z.string().nullable(),
  commit: z.string(),
  /** It was read with a git account of whoever added it, and not as everybody can. */
  authenticated: z.boolean(),
});
export type SkillGitOrigin = z.infer<typeof SkillGitOrigin>;

export const SkillOrigin = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('written') }),
  z.object({ kind: z.literal('upload') }),
  z.object({ kind: z.literal('git'), ...SkillGitOrigin.shape }),
]);
export type SkillOrigin = z.infer<typeof SkillOrigin>;

export const SkillView = z.object({
  id: Id,
  name: z.string(),
  description: z.string(),
  whenToUse: z.string(),
  scope: SkillScope,
  /** Set when the scope is `project`. */
  projectId: Id.nullable(),
  status: SkillStatus,
  /** New sessions have it unless they choose their skills themselves. */
  onByDefault: z.boolean(),
  /** Sessions use this one from their next turn on. */
  version: z.number().int().positive(),
  origin: SkillOrigin,
  /** Without the instructions. */
  fileCount: z.number().int().nonnegative(),
  bytes: z.number().int().positive(),
  /** Whether the caller may change it. */
  manageable: z.boolean(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type SkillView = z.infer<typeof SkillView>;
export const SkillDetail = SkillView.extend({ content: SkillContent });
export type SkillDetail = z.infer<typeof SkillDetail>;

/** Written by the platform's authors, to start from. */
export const SkillTemplate = z.object({ name: SkillName, content: SkillContent });
export type SkillTemplate = z.infer<typeof SkillTemplate>;

export const SkillListQuery = z.object({
  /** Also those of this project. Without it: all that the caller can see. */
  projectId: Id.optional(),
});
export type SkillListQuery = z.infer<typeof SkillListQuery>;

export const SkillVersionView = z.object({
  version: z.number().int().positive(),
  origin: SkillOrigin,
  fileCount: z.number().int().nonnegative(),
  bytes: z.number().int().positive(),
  /** Null when they are no longer a member. */
  createdBy: UserRef.nullable(),
  createdAt: Timestamp,
});
export type SkillVersionView = z.infer<typeof SkillVersionView>;

/** A repository of the caller, or a public one, and where in it to look. */
export const SkillGitSource = z
  .object({
    host: GitHostKind,
    /** `owner/name`, read with a git account of the caller. */
    fullName: z.string().min(3).max(300).optional(),
    /** The address of a public repository, read without an account. */
    url: z.url().max(500).optional(),
    accountId: Id.optional(),
    /** A branch, a tag or a commit. When left out: the default branch. */
    ref: GitRef.optional(),
    path: SkillFolder.default(''),
  })
  .refine(({ fullName, url }) => (fullName === undefined) !== (url === undefined), {
    path: ['fullName'],
    error: 'name the repository, or give its address',
  });
export type SkillGitSource = z.infer<typeof SkillGitSource>;

const placement = {
  name: SkillName,
  scope: SkillScope,
  projectId: Id.optional(),
  onByDefault: z.boolean().default(false),
};
const rightProject = ({ scope, projectId }: { scope: SkillScope; projectId?: string | undefined }) =>
  (scope === 'project') === (projectId !== undefined);
const WRONG_PROJECT = { path: ['projectId'], error: 'goes with the scope `project`, and only with it' };

export const CreateSkill = z.discriminatedUnion('from', [
  z
    .object({ from: z.literal('written'), ...placement, content: SkillContent })
    .refine(rightProject, WRONG_PROJECT),
  z
    .object({ from: z.literal('upload'), ...placement, content: SkillContent })
    .refine(rightProject, WRONG_PROJECT),
  /** The api reads it again itself, at the commit that was shown if one is given. */
  z
    .object({
      from: z.literal('git'),
      ...placement,
      source: SkillGitSource,
      commit: z
        .string()
        .regex(/^[0-9a-f]{40,64}$/)
        .optional(),
    })
    .refine(rightProject, WRONG_PROJECT),
]);
export type CreateSkill = z.infer<typeof CreateSkill>;

export const UpdateSkill = z.object({
  status: SkillStatus.optional(),
  onByDefault: z.boolean().optional(),
});
export type UpdateSkill = z.infer<typeof UpdateSkill>;

/** Makes a new version. Refused with `conflict` when somebody else made one since `basedOn`. */
export const PutSkillContent = z.object({
  basedOn: z.number().int().positive(),
  content: SkillContent,
});
export type PutSkillContent = z.infer<typeof PutSkillContent>;

/** A skill that was found in a repository or in an upload, before anything is stored. */
export const FoundSkill = z.object({
  /** The folder it is in. */
  path: z.string(),
  /** From its front matter, else from its folder. Not always one that the rules accept. */
  name: z.string(),
  description: z.string(),
  /** Null when it cannot be added, and always for a repository: it is read again when it is added. */
  content: SkillContent.nullable(),
  /** Whether it can be added, if need be under another name. */
  addable: z.boolean(),
  /** Why it cannot, or that it needs another name. */
  problem: z.string().nullable(),
  /** What it has and the platform leaves out, such as a field of the front matter that gives rights. */
  ignored: z.array(z.string()),
});
export type FoundSkill = z.infer<typeof FoundSkill>;
export const FoundSkills = z.object({
  /** Null for an upload. */
  commit: z.string().nullable(),
  items: z.array(FoundSkill),
  /** There are more than are shown. */
  truncated: z.boolean(),
});
export type FoundSkills = z.infer<typeof FoundSkills>;

/** The files of a folder that somebody chose. For a zip file the body is the file itself. */
export const ReadSkillFolder = z.object({
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(500),
        content: z.base64(),
        executable: z.boolean().default(false),
      }),
    )
    .min(1)
    .max(500),
});
export type ReadSkillFolder = z.infer<typeof ReadSkillFolder>;

export const SkillIds = z
  .array(Id)
  .max(MAX_SESSION_SKILLS)
  .refine((ids) => new Set(ids).size === ids.length, { error: 'must not name a skill twice' });
export const PutSessionSkills = z.strictObject({ skillIds: SkillIds });
export type PutSessionSkills = z.infer<typeof PutSessionSkills>;

export const SessionSkillView = SkillView.pick({
  id: true,
  name: true,
  description: true,
  scope: true,
  status: true,
  version: true,
}).extend({ grantedAt: Timestamp });
export type SessionSkillView = z.infer<typeof SessionSkillView>;

/**
 * A skill that a turn has. The runtime fetches what it does not have yet with `skill.request`: a
 * `SkillPackage` as JSON in UTF-8, whose SHA-256 is `digest`.
 */
export const TurnSkill = z.object({
  /** Of the version. */
  id: Id,
  name: SkillName,
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  /** The length of the package. */
  bytes: z.number().int().positive(),
});
export type TurnSkill = z.infer<typeof TurnSkill>;
export const SkillPackage = z.object({ name: SkillName, ...SkillContent.shape });
export type SkillPackage = z.infer<typeof SkillPackage>;
