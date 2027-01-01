import { z } from 'zod';
import { Attachment } from './attachments.ts';
import { BackgroundAnswer, BackgroundTask } from './background.ts';
import { Id, Timestamp } from './common.ts';
import { GitCommit } from './git.ts';
import { MachineServersAnswer, MachineServersTask } from './machine-servers.ts';
import { PreviewNetwork } from './preview-network.ts';

/**
 * Looking at the files, the history and the outputs of a session (ADR 0037). The machine answers one
 * question at a time and only reads. Every answer is limited in size.
 */

/** What a runtime says in its hello when it answers `workspace.request`. A later one can do more. */
export const WORKSPACE_VERSION = 3;

/** The most of a file that travels in one answer, and in one part of an artifact. */
export const FILE_CHUNK_BYTES = 512 * 1024;
export const MAX_DIRECTORY_PAGE = 500;
export const MAX_SEARCH_RESULTS = 200;
export const MAX_LOG_PAGE = 100;
export const MAX_COMPARED_FILES = 1_000;
/** Characters of the diff of one file. */
export const MAX_FILE_DIFF = 512 * 1024;
export const MAX_REPOSITORIES = 20;
export const MAX_BRANCHES = 20;
export const MAX_REMOTE_BRANCHES = 100;
export const MAX_UNPUSHED = 50;

/** What no setting can exceed. The table knows the first one too. */
export const MAX_ARTIFACT_BYTES = 25 * 1024 * 1024;
export const MAX_VIEW_BYTES = 4 * 1024 * 1024;
export const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024;

/**
 * A file or directory, from the workspace on and with `/` between its parts. Empty for the workspace
 * itself. The machine checks where it leads, links included.
 */
export const WorkspacePath = z
  .string()
  .max(4_096)
  .refine((path) => path === '' || !/^\/|\0|(?:^|\/)\.{0,2}(?:\/|$)/.test(path), {
    error: 'must be a path within the workspace, without . and ..',
  });
export type WorkspacePath = z.infer<typeof WorkspacePath>;
/** A file, from its repository on. */
const FilePath = WorkspacePath.min(1);

/** The name of a branch, or a commit. Never something that git takes for an option. */
export const Revision = z
  .string()
  .min(1)
  .max(255)
  .regex(/^(?!-)[^\s\0~^:?*[\\]+$/, { error: 'must be the name of a branch or a commit' })
  .refine((name) => !name.includes('..') && !name.includes('@{'), {
    error: 'must be the name of a branch or a commit',
  });

const Count = z.number().int().nonnegative();

/** Two states of a repository to compare. `base` is the branch that the work is compared with. */
export const ComparedRange = z.discriminatedUnion('kind', [
  /** Everything since the session began, committed or not. */
  z.strictObject({ kind: z.literal('base_to_files') }),
  z.strictObject({ kind: z.literal('base_to_head') }),
  z.strictObject({ kind: z.literal('head_to_files') }),
  /** What one commit changed. For a merge, compared with its first parent. */
  z.strictObject({ kind: z.literal('commit'), commit: GitCommit }),
]);
export type ComparedRange = z.infer<typeof ComparedRange>;

/** A question about the workspace. `repository` is where a repository is in it. */
export const WorkspaceQuery = z.discriminatedUnion('kind', [
  /** The repositories with their branches, and what was not pushed. */
  z.strictObject({ kind: z.literal('overview') }),
  z.strictObject({
    kind: z.literal('list'),
    path: WorkspacePath,
    /** Also what git ignores. */
    ignored: z.boolean().default(false),
    offset: Count.default(0),
  }),
  z.strictObject({
    kind: z.literal('search'),
    /** Part of the path, whatever the case. */
    text: z.string().trim().min(1).max(200),
    ignored: z.boolean().default(false),
  }),
  z.strictObject({
    kind: z.literal('file'),
    path: WorkspacePath,
    offset: Count.default(0),
    length: z.number().int().min(1).max(FILE_CHUNK_BYTES).default(FILE_CHUNK_BYTES),
    /** As it was in this commit. Null: as it is now. */
    commit: GitCommit.nullable().default(null),
  }),
  z.strictObject({
    kind: z.literal('log'),
    repository: WorkspacePath,
    /** Null: what is checked out. */
    revision: Revision.nullable().default(null),
    /** Only commits that changed this file, also under earlier names. From the repository on. */
    path: FilePath.nullable().default(null),
    offset: Count.default(0),
    limit: z.number().int().min(1).max(MAX_LOG_PAGE).default(30),
  }),
  z.strictObject({ kind: z.literal('commit'), repository: WorkspacePath, commit: GitCommit }),
  z.strictObject({ kind: z.literal('compare'), repository: WorkspacePath, range: ComparedRange }),
  z.strictObject({
    kind: z.literal('diff'),
    repository: WorkspacePath,
    range: ComparedRange,
    path: FilePath,
    /** What the file was called before. */
    previousPath: FilePath.nullable().default(null),
  }),
]);
export type WorkspaceQuery = z.infer<typeof WorkspaceQuery>;
/** As somebody sends it, without what has a default. */
export type WorkspaceQueryInput = z.input<typeof WorkspaceQuery>;

/** How a file differs from the last commit. For a directory: what differs most in it. */
export const GitMark = z.enum(['added', 'modified', 'deleted', 'renamed', 'untracked', 'conflicted']);
export type GitMark = z.infer<typeof GitMark>;

export const DirectoryEntry = z.object({
  name: z.string(),
  /** `link`: it leads somewhere that is not shown. Other links count as what they lead to. */
  kind: z.enum(['file', 'directory', 'link', 'other']),
  /** Null for what is not a file. */
  bytes: Count.nullable(),
  modifiedAt: Timestamp.nullable(),
  mark: GitMark.nullable(),
  ignored: z.boolean(),
  /** It is the top of a repository. */
  repository: z.boolean(),
});
export type DirectoryEntry = z.infer<typeof DirectoryEntry>;

export const WorkspaceCommit = z.object({
  commit: GitCommit,
  subject: z.string(),
  author: z.string(),
  at: Timestamp,
});
export type WorkspaceCommit = z.infer<typeof WorkspaceCommit>;

export const WorkspaceBranch = WorkspaceCommit.pick({ commit: true, subject: true, at: true }).extend({
  name: z.string().max(255),
  /** Whether the host has it, as far as this machine knows. */
  published: z.boolean(),
  /** Commits that the base does not have, and the other way round. Null: there is nothing to compare. */
  ahead: Count.nullable(),
  behind: Count.nullable(),
  /** Commits that no branch at the host has. */
  unpushed: Count,
});
export type WorkspaceBranch = z.infer<typeof WorkspaceBranch>;

export const WorkspaceRepository = z.object({
  path: WorkspacePath,
  name: z.string(),
  /** Null while no branch is checked out. */
  branch: z.string().max(255).nullable(),
  /** Null in an empty repository. */
  commit: GitCommit.nullable(),
  /** What the work is compared with. */
  base: z.string().max(255).nullable(),
  /** Files with changes that no commit has. */
  uncommitted: Count,
  /** The one that changed last comes first. */
  branches: z.array(WorkspaceBranch).max(MAX_BRANCHES),
  /** Names of branches that only the host has. */
  remoteBranches: z.array(z.string().max(255)).max(MAX_REMOTE_BRANCHES),
  /** Commits of any local branch that the host does not have. */
  unpushed: z.array(WorkspaceCommit).max(MAX_UNPUSHED),
});
export type WorkspaceRepository = z.infer<typeof WorkspaceRepository>;

/** The control plane keeps the last one, so that it can be read when the machine is gone. */
export const WorkspaceOverview = z.object({
  /** Where the workspace is on the machine. */
  directory: z.string(),
  repositories: z.array(WorkspaceRepository).max(MAX_REPOSITORIES),
});
export type WorkspaceOverview = z.infer<typeof WorkspaceOverview>;

/** One file of a comparison. */
export const ComparedFile = z.object({
  path: FilePath,
  previousPath: FilePath.nullable(),
  change: z.enum(['added', 'modified', 'deleted', 'renamed']),
  binary: z.boolean(),
  additions: Count,
  deletions: Count,
});
export type ComparedFile = z.infer<typeof ComparedFile>;

const Compared = z.object({
  files: z.array(ComparedFile).max(MAX_COMPARED_FILES),
  /** All of them, also those that are too many to list. */
  total: Count,
});

/** What kind of file it is, by its first bytes and its name. Decides how it is shown. */
export const FileKind = z.enum(['text', 'markdown', 'image', 'pdf', 'binary']);
export type FileKind = z.infer<typeof FileKind>;

export const WorkspaceAnswer = z.discriminatedUnion('kind', [
  WorkspaceOverview.extend({ kind: z.literal('overview') }),
  z.object({
    kind: z.literal('list'),
    path: WorkspacePath,
    entries: z.array(DirectoryEntry).max(MAX_DIRECTORY_PAGE),
    /** Where the next page starts. Null: this was the last one. */
    nextOffset: Count.nullable(),
    total: Count,
  }),
  z.object({
    kind: z.literal('search'),
    paths: z.array(WorkspacePath).max(MAX_SEARCH_RESULTS),
    /** There may be more. */
    truncated: z.boolean(),
  }),
  z.object({
    kind: z.literal('file'),
    path: WorkspacePath,
    /** Of the whole file. */
    bytes: Count,
    modifiedAt: Timestamp.nullable(),
    fileKind: FileKind,
    mediaType: z.string(),
    offset: Count,
    /** Known secrets of the session are masked in it. */
    data: z.base64(),
    /** The repository that has it, and where it is in there. Null: none. */
    repository: z.object({ path: WorkspacePath, file: FilePath }).nullable(),
  }),
  z.object({
    kind: z.literal('log'),
    commits: z.array(WorkspaceCommit).max(MAX_LOG_PAGE),
    nextOffset: Count.nullable(),
  }),
  Compared.extend({
    kind: z.literal('commit'),
    commit: WorkspaceCommit.extend({ message: z.string(), parents: z.array(GitCommit) }),
  }),
  Compared.extend({ kind: z.literal('compare') }),
  z.object({
    kind: z.literal('diff'),
    path: FilePath,
    binary: z.boolean(),
    /** As `git diff` prints it, from the first change on. */
    text: z.string(),
    truncated: z.boolean(),
  }),
]);
export type WorkspaceAnswer = z.infer<typeof WorkspaceAnswer>;
export type WorkspaceAnswerOf<Kind extends WorkspaceQuery['kind']> = Extract<WorkspaceAnswer, { kind: Kind }>;

/** Why a question has no answer. */
export const WorkspaceProblem = z.enum([
  'not_found',
  /** It is a directory, or the other way round. */
  'wrong_kind',
  /** It leads out of the workspace, or to what the platform or git keep there for themselves. */
  'not_allowed',
  'too_large',
  /** There is no repository, or it has no such commit. */
  'no_repository',
  'no_commit',
  /** An old version of the file could not be fetched from the host. */
  'unreachable',
  /** Too many questions at once. */
  'busy',
  'timed_out',
  /** The runtime of the machine is from before there were such questions. */
  'too_old',
  /** The settings of the organization do not allow it. */
  'turned_off',
  /** The session has as many bytes of artifacts as it may. */
  'full',
  'failed',
]);
export type WorkspaceProblem = z.infer<typeof WorkspaceProblem>;

const Refused = z.object({
  ok: z.literal(false),
  problem: WorkspaceProblem,
  /** A sentence for the person who asked. */
  error: z.string().max(1_000),
});

// ---------------------------------------------------------------- Artifacts

export const ArtifactTitle = z.string().trim().min(1).max(200);

/** A file that a session produced, of which the control plane has a copy. */
export const Artifact = z.object({
  id: Id,
  title: ArtifactTitle,
  /** Where it was on the machine. A new file in the same place takes the place of the old one. */
  path: WorkspacePath,
  fileKind: FileKind,
  mediaType: z.string(),
  bytes: z.number().int().nonnegative().max(MAX_ARTIFACT_BYTES),
  /** Changes with the content. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Artifact = z.infer<typeof Artifact>;

/** Something for the runtime to do. Besides questions, keeping a file as an artifact and ending a process. */
export const WorkspaceTask = z.union([
  WorkspaceQuery,
  /** `path` is absolute, or from where the turn works. */
  z.strictObject({
    kind: z.literal('keep'),
    path: z.string().min(1).max(4_096),
    title: ArtifactTitle.nullable(),
    turnId: Id,
  }),
  BackgroundTask,
  MachineServersTask,
]);
export type WorkspaceTask = z.infer<typeof WorkspaceTask>;

export const WorkspaceOutcome = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    answer: z.union([
      WorkspaceAnswer,
      z.object({ kind: z.literal('keep'), artifact: Artifact }),
      BackgroundAnswer,
      MachineServersAnswer,
    ]),
  }),
  Refused,
]);
export type WorkspaceOutcome = z.infer<typeof WorkspaceOutcome>;

/** Answers one `artifact.offer` or `artifact.part`. */
export const ArtifactReply = z.union([
  /** Send the part from here on. */
  z.object({ ok: z.literal(true), next: Count, artifact: z.null() }),
  /** The control plane has all of it, perhaps since before. */
  z.object({ ok: z.literal(true), next: z.null(), artifact: Artifact }),
  Refused,
]);
export type ArtifactReply = z.infer<typeof ArtifactReply>;

/** An image that was sent in the conversation. */
export const SentImage = Attachment.extend({ messageId: Id, sentAt: Timestamp });
export type SentImage = z.infer<typeof SentImage>;

/** What a session produced, as far as the control plane has it. It outlives the machine. */
export const SessionOutputs = z.object({
  /** As of the last turn, or since somebody looked. Null: nobody did yet. */
  overview: WorkspaceOverview.nullable(),
  overviewAt: Timestamp.nullable(),
  /** The newest first. */
  artifacts: z.array(Artifact),
  images: z.array(SentImage),
  /** Of the artifacts. */
  usedBytes: Count,
  limits: z.object({
    /** Whether new ones are kept. */
    enabled: z.boolean(),
    artifactBytes: Count,
    sessionBytes: Count,
  }),
  /** Whether the caller can look at the files on the machine now, and otherwise why not. */
  files: z.object({
    available: z.boolean(),
    reason: z
      .enum([
        'not_owner',
        'turned_off',
        'no_machine',
        'machine_paused',
        'machine_starting',
        'machine_too_old',
      ])
      .nullable(),
    viewBytes: Count,
    downloadBytes: Count,
  }),
  /** How HTML is shown. Without an address the browser shows it by itself, alone, without files next to it. */
  previews: z.object({ hasAddress: z.boolean(), network: PreviewNetwork }),
});
export type SessionOutputs = z.infer<typeof SessionOutputs>;

const Flag = z.enum(['0', '1']).default('0');
/** `download=1` saves the file instead of showing it. */
export const FileContentQuery = z.object({
  path: WorkspacePath,
  commit: GitCommit.optional(),
  download: Flag,
});
export const ArtifactContentQuery = z.object({ download: Flag });
