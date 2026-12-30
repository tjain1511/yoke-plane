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
import { GIT_ACCOUNT_IDS } from './demo-git.ts';

const COMMIT = '8c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d';
const BRANCH = 'yoke/1f0c2a9b-csv-export';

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

/** The work of sessions in repositories. One session of the demo has some; others begin without. */
export function createDemoRepositories(now: number) {
  const works = new Map<string, RepositoryChanges>([[SESSION_IDS.expiring, repositoryChanges()]]);
  const operations = new Map<string, RepositoryOperation>();

  /** Gives a session of the demo its repository. */
  const withWork = (session: Session): Session =>
    works.has(session.id) ? { ...session, repository: workRepository() } : session;

  const viewOf = ({ id, title }: Session, repository: SessionRepository): SessionRepositoryView => {
    const changes = works.get(id) ?? null;
    const view = repositoryView(now, { repository, changes, changesAt: changes && timestamps(now)(0) });
    const { body } = view.suggestion.pullRequest;
    return { ...view, suggestion: { commitMessage: title, pullRequest: { title, body, draft: true } } };
  };

  function carryOut(session: Session, action: RepositoryAction, send: Send): RepositoryOutcome {
    const { repository } = session;
    const changes = works.get(session.id) ?? null;
    const done = { ok: true, changes, diff: null, commit: null, pushed: null } as const;
    if (action.kind === 'refresh' || !changes || !repository) return done;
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
      works.set(session.id, next);
      send({ v: 1, type: 'repository.committed', commit, repository });
      return { ...done, changes: next, commit };
    }
    const next: RepositoryChanges = {
      ...changes,
      published: true,
      counts: { ...counts, unpushed: 0 },
      files: files.map((one) => (one.state === 'committed' ? { ...one, state: 'pushed' } : one)),
    };
    works.set(session.id, next);
    const branch = changes.branch ?? BRANCH;
    send({ v: 1, type: 'repository.pushed', branch, commits: counts.unpushed, repository });
    return { ...done, changes: next, pushed: counts.unpushed };
  }

  /** `setRepository` keeps what became of it in the session. */
  function route(
    session: Session,
    method: string,
    [resource, id]: string[],
    body: unknown,
    { send, setRepository }: { send: Send; setRepository: (repository: SessionRepository) => void },
  ): unknown {
    const { repository } = session;
    if (!repository) return undefined;
    if (resource === 'operations') {
      if (method === 'GET') return operations.get(id ?? '');
      const action = RepositoryAction.parse(body);
      const operation: RepositoryOperation = {
        id: crypto.randomUUID(),
        action,
        outcome: null,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      operations.set(operation.id, operation);
      setTimeout(() => {
        operations.set(operation.id, { ...operation, outcome: carryOut(session, action, send) });
      }, 500);
      return operation;
    }
    if (resource === 'pull-request' && id === undefined) {
      const { title, draft = true } = PullRequestText.parse(body);
      const pullRequest = demoPullRequest(Date.now(), { title, draft });
      const next = { ...repository, pullRequest };
      setRepository(next);
      send({ v: 1, type: 'repository.pull_request', before: null, repository: next });
      return viewOf(session, next);
    }
    return viewOf(session, repository);
  }
  return { withWork, route };
}
