import {
  type ChangedFile,
  type FileDiff,
  type PullRequest,
  PullRequestText,
  RepositoryAction,
  type RepositoryChanges,
  type RepositoryOperation,
  type RepositoryOutcome,
  type Session,
  type SessionRepository,
  type SessionRepositoryView,
  type StoredSessionEvent,
} from '@yoke/contracts';
import { SESSION_IDS, timestamps } from './demo-data.ts';
import { repositoriesOf } from '../features/git/repositories.ts';
import { GIT_ACCOUNT_IDS } from './demo-git.ts';

const COMMIT = '8c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d';
const BRANCH = 'yoke/1f0c2a9b-csv-export';

/** Those of the demo session that has several. */
export const REPOSITORY_IDS = {
  web: '0193f3a0-0000-7000-8000-0000000d0001',
  api: '0193f3a0-0000-7000-8000-0000000d0002',
  plans: '0193f3a0-0000-7000-8000-0000000d0003',
};
/** The sessions that show a panel with a bit of everything, asleep and awake: two repositories each. */
const FULL = [
  {
    ...{ sessionId: SESSION_IDS.paused, branch: 'yoke/7be2d91c-write-the-release-notes-for-2-4' },
    ...{ web: '0193f3a0-0000-7000-8000-0000000d0004', api: '0193f3a0-0000-7000-8000-0000000d0005' },
  },
  {
    ...{ sessionId: SESSION_IDS.streaming, branch: 'yoke/52d0c4e8-find-out-why-the-login-test-is-flaky' },
    ...{ web: '0193f3a0-0000-7000-8000-0000000d0006', api: '0193f3a0-0000-7000-8000-0000000d0007' },
  },
];
/** One that could not be cloned, until somebody tries again. */
const missingRepository = (): SessionRepository =>
  workRepository({
    id: REPOSITORY_IDS.plans,
    fullName: 'acme/plans',
    url: 'https://github.com/acme/plans',
    ...{ branch: null, commit: null, status: 'failed', problem: 'unreachable' },
  });
const apiRepository = (change: Partial<SessionRepository> = {}): SessionRepository =>
  workRepository({
    id: REPOSITORY_IDS.api,
    fullName: 'acme/api',
    url: 'https://github.com/acme/api',
    directory: 'api',
    ...change,
  });

export const workRepository = (change: Partial<SessionRepository> = {}): SessionRepository => ({
  host: 'github',
  fullName: 'acme/web',
  url: 'https://github.com/acme/web',
  accountId: GIT_ACCOUNT_IDS.app,
  requestedRef: null,
  branch: BRANCH,
  commit: COMMIT,
  status: 'ready',
  problem: null,
  baseBranch: 'main',
  workBranch: BRANCH,
  pullRequest: null,
  ...change,
});

export const demoPullRequest = (now: number, change: Partial<PullRequest> = {}): PullRequest => ({
  number: 128,
  url: 'https://github.com/acme/web/pull/128',
  title: 'Export the report as CSV',
  state: 'open',
  draft: true,
  checks: 'pending',
  head: BRANCH,
  base: 'main',
  refreshedAt: timestamps(now)(0),
  ...change,
});

const file = (
  path: string,
  change: ChangedFile['change'],
  [additions, deletions]: [number, number],
  state: ChangedFile['state'] = 'uncommitted',
): ChangedFile => ({ path, change, additions, deletions, binary: false, state });

export const repositoryChanges = (change: Partial<RepositoryChanges> = {}): RepositoryChanges => ({
  branch: BRANCH,
  commit: COMMIT,
  base: 'main',
  published: false,
  counts: { files: 4, additions: 96, deletions: 11, uncommitted: 3, ahead: 1, behind: 0, unpushed: 1 },
  files: [
    file('package.json', 'modified', [2, 1]),
    file('src/export/csv.ts', 'added', [58, 0], 'committed'),
    file('src/export/report.ts', 'modified', [36, 4]),
    file('src/legacy/dump.sh', 'deleted', [0, 6]),
  ],
  commits: [{ commit: COMMIT, subject: 'Write rows as CSV' }],
  ...change,
});

export const repositoryView = (
  now: number,
  change: Partial<SessionRepositoryView> = {},
): SessionRepositoryView => ({
  access: 'selected',
  repository: workRepository(),
  changes: repositoryChanges(),
  changesAt: timestamps(now)(-60_000),
  pullRequestName: 'pull request',
  suggestion: {
    commitMessage: 'Prototype the export to CSV',
    pullRequest: {
      title: 'Prototype the export to CSV',
      body: 'Commits:\n\n- Write rows as CSV\n\nMade in the session [Prototype the export to CSV](http://127.0.0.1:5173/).',
      draft: true,
    },
  },
  ...change,
});

export const fileDiff = (path: string): FileDiff => ({
  path,
  binary: false,
  truncated: false,
  text: [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -12,6 +12,8 @@ export function report(rows: Row[]) {',
    '   const sorted = rows.toSorted(byDate);',
    '-  return JSON.stringify(sorted);',
    '+  if (format === "csv") return toCsv(sorted);',
    '+',
    '+  return JSON.stringify(sorted, null, 2);',
    ' }',
    '',
  ].join('\n'),
});

type Send = (event: StoredSessionEvent) => void;

/** The work of sessions in repositories. Three sessions of the demo have some; others begin without. */
export function createDemoRepositories(now: number) {
  /** By the ID of the repository. */
  const works = new Map<string, RepositoryChanges>([
    [REPOSITORY_IDS.web, repositoryChanges()],
    [
      REPOSITORY_IDS.api,
      repositoryChanges({
        published: true,
        counts: { files: 1, additions: 18, deletions: 2, uncommitted: 0, ahead: 1, behind: 0, unpushed: 0 },
        files: [file('routes/export.ts', 'modified', [18, 2], 'pushed')],
        commits: [{ commit: COMMIT, subject: 'Serve the export' }],
      }),
    ],
    ...FULL.flatMap(({ branch, web, api }): [string, RepositoryChanges][] => [
      [
        web,
        repositoryChanges({
          branch,
          counts: { files: 1, additions: 24, deletions: 3, uncommitted: 0, ahead: 1, behind: 0, unpushed: 1 },
          files: [file('docs/releases/2.4.md', 'modified', [24, 3], 'committed')],
          commits: [{ commit: COMMIT, subject: 'Add the notes for 2.4' }],
        }),
      ],
      [api, repositoryChanges({ branch })],
    ]),
  ]);
  const operations = new Map<string, RepositoryOperation>();

  /** Gives a session of the demo its repositories. */
  const withWork = (session: Session): Session => {
    const full = FULL.find(({ sessionId }) => sessionId === session.id);
    if (full) {
      const { branch } = full;
      const web = workRepository({ id: full.web, directory: 'web', branch, workBranch: branch });
      const api = apiRepository({ id: full.api, branch, workBranch: branch });
      return { ...session, repository: web, repositories: [web, api] };
    }
    if (session.id !== SESSION_IDS.expiring) return session;
    const repository = workRepository({ id: REPOSITORY_IDS.web, directory: 'web' });
    return { ...session, repository, repositories: [repository, apiRepository(), missingRepository()] };
  };

  const viewOf = ({ title }: Session, repository: SessionRepository): SessionRepositoryView => {
    const changes = works.get(repository.id ?? '') ?? null;
    const view = repositoryView(now, { repository, changes, changesAt: changes && timestamps(now)(0) });
    const { body } = view.suggestion.pullRequest;
    return { ...view, suggestion: { commitMessage: title, pullRequest: { title, body, draft: true } } };
  };

  function carryOut(repository: SessionRepository, action: RepositoryAction, send: Send): RepositoryOutcome {
    const id = repository.id ?? '';
    const changes = works.get(id) ?? null;
    const done = { ok: true, changes, diff: null, commit: null, pushed: null } as const;
    if (action.kind === 'refresh' || !changes) return done;
    if (action.kind === 'diff') return { ...done, changes: null, diff: fileDiff(action.path) };
    const { counts, files, commits } = changes;
    if (action.kind === 'commit') {
      const commit = { commit: COMMIT, subject: action.message.split('\n')[0] ?? '' };
      const next: RepositoryChanges = {
        ...changes,
        counts: { ...counts, uncommitted: 0, ahead: counts.ahead + 1, unpushed: counts.unpushed + 1 },
        files: files.map((one) => (one.state === 'uncommitted' ? { ...one, state: 'committed' } : one)),
        commits: [commit, ...commits],
      };
      works.set(id, next);
      send({ v: 1, type: 'repository.committed', commit, repository });
      return { ...done, changes: next, commit };
    }
    const next: RepositoryChanges = {
      ...changes,
      published: true,
      counts: { ...counts, unpushed: 0 },
      files: files.map((one) => (one.state === 'committed' ? { ...one, state: 'pushed' } : one)),
    };
    works.set(id, next);
    const branch = changes.branch ?? BRANCH;
    send({ v: 1, type: 'repository.pushed', branch, commits: counts.unpushed, repository });
    return { ...done, changes: next, pushed: counts.unpushed };
  }

  /** `setRepositories` keeps what became of them in the session. */
  function route(
    session: Session,
    {
      method,
      repositoryId,
      path: [resource, id],
      body,
    }: { method: string; repositoryId?: string | undefined; path: string[]; body: unknown },
    { send, setRepositories }: { send: Send; setRepositories: (repositories: SessionRepository[]) => void },
  ): unknown {
    const all = repositoriesOf(session);
    const repository = all.find((one) => repositoryId === undefined || one.id === repositoryId);
    if (!repository) return undefined;
    if (resource === 'operations') {
      if (method === 'GET') return operations.get(id ?? '');
      const action = RepositoryAction.parse(body);
      const operation: RepositoryOperation = {
        id: crypto.randomUUID(),
        repositoryId: repository.id ?? null,
        action,
        outcome: null,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      if (action.kind === 'clone') {
        const say = (status: 'cloning' | 'ready') => {
          const next = { ...repository, status, problem: null, branch: 'main', commit: COMMIT };
          setRepositories(all.map((one) => (one === repository ? next : one)));
          send({
            ...{ v: 1, type: 'repository.status', turnId: null, repository: next, replaced: false },
            ...(status === 'ready' ? { change: 'cloned', seconds: 3 } : { change: 'cloning' }),
          });
        };
        say('cloning');
        const far = (phase: 'history' | 'files', percent: number | null) => {
          const repositoryId = repository.id ?? '';
          send({ v: 1, type: 'repository.progress', turnId: null, repositoryId, phase, percent });
        };
        setTimeout(far, 800, 'history', 35);
        setTimeout(far, 1_800, 'history', 80);
        setTimeout(far, 3_000, 'files', null);
        setTimeout(() => {
          say('ready');
        }, 4_500);
      }
      operations.set(operation.id, operation);
      setTimeout(() => {
        operations.set(operation.id, { ...operation, outcome: carryOut(repository, action, send) });
      }, 500);
      return operation;
    }
    if (resource === 'pull-request' && id === undefined) {
      const { title, draft = true } = PullRequestText.parse(body);
      const pullRequest = demoPullRequest(Date.now(), { title, draft });
      const next = { ...repository, pullRequest };
      setRepositories(all.map((one) => (one === repository ? next : one)));
      send({ v: 1, type: 'repository.pull_request', before: null, repository: next });
      return viewOf(session, next);
    }
    return viewOf(session, repository);
  }
  return { withWork, route };
}
