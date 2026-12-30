import { isAtGitHost } from '@yoke/contracts';
import type {
  CloneProgress,
  GitCloneProblem,
  GitHostKind,
  RepositoryProblem,
  Session,
  SessionRepository,
  SessionRepositoryInput,
} from '@yoke/contracts';

/** `owner/name` of an address, or the address when it has another form. */
export function nameOfAddress(url: string): string {
  if (!URL.canParse(url)) return url;
  const path = new URL(url).pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  return path === '' ? url : path;
}

export const repositoryName = ({ fullName, url }: SessionRepositoryInput) =>
  fullName ?? nameOfAddress(url ?? '');

/** All that a session works in. One stored before there could be several has only the first. */
export const repositoriesOf = ({
  repository,
  repositories,
}: Pick<Session, 'repository' | 'repositories'>): SessionRepository[] =>
  repositories ?? (repository ? [repository] : []);

/** Whether both are the same repository, however it was named. */
export const isSameChoice = (a: SessionRepositoryInput, b: SessionRepositoryInput) =>
  isAtGitHost(a, b.host) && repositoryName(a).toLowerCase() === repositoryName(b).toLowerCase();

/** One that a session has, as somebody would choose it. */
export const choiceOf = ({ host, fullName }: SessionRepository): SessionRepositoryInput => ({
  host,
  fullName,
});

/** What is checked out, as short as possible. */
export const checkedOut = ({ branch, commit, requestedRef }: SessionRepository) =>
  branch ?? commit?.slice(0, 7) ?? requestedRef;

/** How far a clone is, behind the words that it goes on. */
export const progressText = (progress: CloneProgress | null): string | null => {
  if (!progress) return null;
  const { phase, percent } = progress;
  const what = phase === 'history' ? 'the history' : 'the files';
  return percent === null ? what : `${what}, ${String(percent)}%`;
};

/** Why a clone failed and what somebody can do about it. */
export const CLONE_PROBLEMS: Record<GitCloneProblem, string> = {
  no_access: 'It does not exist, or the git account may not read it. Check the access there, then try again.',
  ref_not_found: 'The branch, tag or commit does not exist there. Create it, then try again.',
  account_unavailable: 'The git account was disconnected or has expired. Connect it again, then try again.',
  not_allowed: 'The rules of the organization do not allow this repository.',
  unreachable: 'The git host did not answer. Try again in a moment.',
  git_missing: 'The machine has no git. An administrator has to use an image that has it.',
  failed: 'Something went wrong while cloning. Try again in a moment.',
};
/** Those that connecting the account again can solve. */
export const needsAccount = (problem: GitCloneProblem | null) =>
  problem === 'no_access' || problem === 'account_unavailable';

/** Why the machine did not do what was asked of the repository. Null: its own words say it. */
export const WORK_PROBLEMS: Record<RepositoryProblem, string | null> = {
  no_access: 'The repository is gone, or the git account may not write to it. Check the access there.',
  ref_not_found: null,
  account_unavailable: 'The git account was disconnected or has expired. Connect it again, then try again.',
  not_allowed: 'The rules of the organization do not allow this repository.',
  unreachable: 'The git host did not answer. Try again in a moment.',
  git_missing: 'The machine has no git. An administrator has to use an image that has it.',
  failed: null,
  busy: 'The agent is working. Wait until it is done.',
  not_cloned: 'The repository is not on the machine. Send a message, and it is cloned.',
  no_work_branch:
    'The session is not on a branch of its own. Ask the agent to make one: nothing is committed or pushed to the base branch from here.',
  nothing_to_commit: 'Everything is committed already.',
  nothing_to_push: 'Everything is pushed already.',
  no_author:
    'Nobody is known to attribute the commit to. Connect a git account, or enter a name and an email address in the settings.',
  push_rejected:
    'The git host has commits on this branch that the machine does not have, or protects it. Ask the agent to pull first.',
  hook_refused: 'A hook of the repository refused.',
  file_unchanged: 'This file has no changes any more.',
  timed_out: 'The machine did not answer in time. Look at the changes again before you repeat it.',
};

export const counted = (count: number, noun: string) =>
  `${String(count)} ${count === 1 ? noun : noun.replace(/y$/, 'ie').concat('s')}`;

/** How to make a token that sessions can work with, at each host. */
export const TOKEN_STEPS: Record<GitHostKind, { what: string; make: string; then: string[] }> = {
  github: {
    what: 'A fine-grained token reaches only the repositories that you choose for it. A classic token with the scope “repo” works too, and reaches every repository of yours.',
    make: 'Make a fine-grained token',
    then: [
      'Choose the owner, the repositories and a short life.',
      'Under “Repository permissions”, set “Contents” and “Pull requests” to “Read and write”.',
    ],
  },
  gitlab: {
    what: 'A personal access token reaches every project that you can reach, so give it a short life.',
    make: 'Make a personal access token',
    then: ['Choose the scopes “api” and “write_repository”.', 'Choose an expiry date that is not far away.'],
  },
};
