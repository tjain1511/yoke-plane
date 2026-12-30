import type { SessionOutputs, WorkspaceProblem } from '@yoke/contracts';
import { ApiError, errorMessage } from '../../api/api-error.ts';
import { sentence } from '../../lib/format.ts';
import type { Range, View } from './workspace-search.ts';

export const VIEW_NAMES: Record<View, string> = {
  files: 'Files',
  changes: 'Changes',
  history: 'History',
  outputs: 'Outputs',
};

export const RANGE_NAMES: Record<Range, string> = {
  base_to_files: 'Everything since the base',
  head_to_files: 'Not committed',
  base_to_head: 'Committed',
};

type Reason = NonNullable<SessionOutputs['files']['reason']>;

/** Why nobody can look at the machine now. What the control plane has is in the outputs. */
export const UNAVAILABLE: Record<Reason, { title: string; text: string }> = {
  not_owner: {
    title: 'Only the owner sees the files',
    text: 'You can read the conversation and the outputs of this session.',
  },
  turned_off: {
    title: 'Files are turned off',
    text: 'The settings of the organization do not allow looking at the files of a session.',
  },
  no_machine: {
    title: 'There is no machine',
    text: 'The files were on the machine and went with it. What was kept is in the outputs.',
  },
  machine_paused: {
    title: 'The machine is paused',
    text: 'Its files are kept. A message or the terminal wakes it up. The outputs are here meanwhile.',
  },
  machine_starting: {
    title: 'The machine is starting',
    text: 'The files show up as soon as it runs.',
  },
  machine_too_old: {
    title: 'This machine cannot show its files',
    text: 'It was started by an earlier version. The next machine of this session can.',
  },
};

const PROBLEMS: Partial<Record<WorkspaceProblem, string>> = {
  not_found: 'There is nothing at this place any more.',
  wrong_kind: 'This is not a file.',
  not_allowed: 'This place is not shown.',
  no_repository: 'There is no repository here.',
  no_commit: 'The repository does not have this commit.',
  unreachable: 'This version is not on the machine, and the git host did not hand it out.',
  busy: 'The machine has many questions to answer. Try again in a moment.',
  timed_out: 'The machine did not answer in time.',
};

export function problemOf(error: unknown): WorkspaceProblem | null {
  if (!(error instanceof ApiError) || error.code !== 'workspace_failed') return null;
  return (error.details?.['problem'] as WorkspaceProblem | undefined) ?? null;
}

export function workspaceError(error: unknown): string {
  const problem = problemOf(error);
  return (problem && PROBLEMS[problem]) ?? sentence(errorMessage(error));
}
