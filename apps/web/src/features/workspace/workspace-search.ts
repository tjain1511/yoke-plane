import { ActivityId, GitCommit, Id, Revision, WorkspacePath } from '@yoke/contracts';
import { z } from 'zod';

/** `outputs` is one artifact. Without one it is the overview, which lists them. */
export const VIEWS = ['overview', 'files', 'changes', 'history', 'outputs', 'access'] as const;
export type View = (typeof VIEWS)[number];
export const RANGES = ['base_to_files', 'head_to_files', 'base_to_head'] as const;
export type Range = (typeof RANGES)[number];

/** Somebody can change an address by hand: what does not fit is left out, and the page still opens. */
const loose = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);

/** What the panel beside the conversation shows, so that a link leads to the same. */
export const WorkspaceSearch = z.object({
  /** Nothing: what the person had last, or it is closed. */
  view: loose(z.enum(VIEWS)),
  /** Of a repository in the workspace. The workspace itself can be one, with an empty path. */
  repository: loose(WorkspacePath),
  /** In the files from the workspace on, elsewhere from the repository on. */
  path: loose(WorkspacePath),
  /** Of the files: a folder that is open in the tree, in place of a file. */
  folder: loose(WorkspacePath),
  /** Where to begin to read, in a file or an artifact. */
  line: loose(z.number().int().positive()),
  commit: loose(GitCommit),
  range: loose(z.enum(RANGES)),
  branch: loose(Revision),
  artifact: loose(Id),
  /** What ran next to the agent, and in which turn. Both or neither. */
  turn: loose(Id),
  activity: loose(ActivityId),
  /** It has the whole page. */
  wide: loose(z.boolean()),
});
export type WorkspaceSearch = z.infer<typeof WorkspaceSearch>;

/** One thing to look at. */
export type Place = Omit<WorkspaceSearch, 'view' | 'wide'> & { view: View };
