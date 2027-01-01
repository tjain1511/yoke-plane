import type { WorkspaceCommit, WorkspaceRepository } from '@yoke/contracts';
import { Button, CopyButton, IconButton, RelativeTime } from '@yoke/ui';
import { ArrowLeft, X } from 'lucide-react';
import { useLog, useWorkspace } from '../../api/workspace-queries.ts';
import { BranchState, RememberedCommits } from './branches.tsx';
import { ComparedFiles } from './compared-files.tsx';
import {
  Choice,
  chosenOf,
  LayoutToggle,
  RepositoryChoice,
  useRepositories,
  WrapToggle,
} from './controls.tsx';
import { Failed, LoadingRows, Quiet, Toolbar } from './parts.tsx';
import { useWorkspaceContext } from './workspace-context.ts';

/** The commits of a repository, and one of them in full. */
export function HistoryView() {
  const { outputs, place } = useWorkspaceContext();
  const { query, repositories } = useRepositories();
  const chosen = repositories && chosenOf(repositories, place.repository);
  if (!outputs.files.available) return <RememberedCommits />;
  if (!repositories) {
    return query.isError ? (
      <Failed title="The repositories could not be read" query={query} />
    ) : (
      <LoadingRows label="Looking for repositories" />
    );
  }
  if (!chosen) return <Quiet>There is no repository in the workspace.</Quiet>;
  if (place.commit !== undefined) {
    return <CommitPage key={place.commit} repository={chosen.path} commit={place.commit} />;
  }
  return <Log repositories={repositories} chosen={chosen} />;
}

/** Stands for what is checked out, which can also be no branch. */
const CHECKED_OUT = '';

function branchesOf({ branch, branches, remoteBranches }: WorkspaceRepository) {
  // What would be lost with the machine is said before one is chosen.
  const others = branches
    .filter(({ name }) => name !== branch)
    .map(({ name, published, unpushed }) => ({
      value: name,
      name: !published ? `${name} (only here)` : unpushed > 0 ? `${name} (partly pushed)` : name,
    }));
  return [
    { value: CHECKED_OUT, name: branch ?? 'What is checked out' },
    ...others,
    ...remoteBranches.map((name) => ({ value: name, name: `${name} (only at the host)` })),
  ];
}

function Log({ repositories, chosen }: { repositories: WorkspaceRepository[]; chosen: WorkspaceRepository }) {
  const { org, session, place, go } = useWorkspaceContext();
  const { branch = CHECKED_OUT, path } = place;
  const repository = chosen.path;
  const revision = branch === CHECKED_OUT ? null : branch;
  const log = useLog(org, session.id, { repository, revision, path: path ?? null });
  const commits = log.data?.pages.flatMap((page) => page.commits);
  const known = branchesOf(chosen);
  // An address can name a branch that is not among the first.
  const options = known.some(({ value }) => value === branch)
    ? known
    : [...known, { value: branch, name: branch }];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar label="History">
        <RepositoryChoice
          repositories={repositories}
          chosen={chosen}
          onChange={(next) => {
            go({ view: 'history', repository: next });
          }}
        />
        <Choice
          label="Branch"
          value={branch}
          options={options}
          onChange={(next) => {
            go({ view: 'history', repository, path, ...(next !== CHECKED_OUT && { branch: next }) });
          }}
        />
        {path !== undefined && (
          <span className="flex min-w-0 items-center rounded-md bg-muted pl-2 text-xs">
            <span className="min-w-0 truncate" title={path}>
              Only {path}
            </span>
            <IconButton
              label="Show the commits of all files"
              className="size-7 [&_svg]:size-3.5"
              onClick={() => {
                go({ view: 'history', repository, branch: place.branch });
              }}
            >
              <X aria-hidden />
            </IconButton>
          </span>
        )}
      </Toolbar>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <BranchState repository={chosen} name={branch === CHECKED_OUT ? chosen.branch : branch} />
        {!commits ? (
          log.isError ? (
            <Failed title="The history could not be read" query={log} />
          ) : (
            <LoadingRows label="Reading the history" rows={9} />
          )
        ) : commits.length === 0 ? (
          <Quiet>There are no commits yet.</Quiet>
        ) : (
          <>
            <ul aria-label="Commits" className="divide-y divide-border border-b border-border">
              {commits.map((commit) => (
                <li key={commit.commit}>
                  <CommitRow repository={repository} commit={commit} path={path} />
                </li>
              ))}
            </ul>
            {log.hasNextPage && (
              <div className="p-3 text-center">
                <Button
                  size="sm"
                  variant="outline"
                  loading={log.isFetchingNextPage}
                  onClick={() => void log.fetchNextPage()}
                >
                  Show older commits
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function CommitRow({
  repository,
  commit: { commit, subject, author, at },
  path,
}: {
  repository: string;
  commit: WorkspaceCommit;
  /** Opens the commit at this file. */
  path?: string | undefined;
}) {
  const { go } = useWorkspaceContext();
  return (
    <button
      type="button"
      className="grid min-h-12 w-full gap-0.5 px-3 py-2 text-left hover:bg-accent focus-visible:-outline-offset-2"
      onClick={() => {
        go({ view: 'history', repository, commit, path });
      }}
    >
      <span className="truncate text-sm">{subject === '' ? 'No message' : subject}</span>
      <span className="flex min-w-0 gap-2 text-xs text-muted-foreground">
        <code className="shrink-0 font-mono">{commit.slice(0, 8)}</code>
        <span className="min-w-0 truncate">{author}</span>
        <RelativeTime value={at} className="ml-auto shrink-0" />
      </span>
    </button>
  );
}

function CommitPage({ repository, commit: id }: { repository: string; commit: string }) {
  const { org, session, place, go } = useWorkspaceContext();
  const answer = useWorkspace(org, session.id, { kind: 'commit', repository, commit: id });
  const { data } = answer;
  const [, ...more] = data?.commit.message.trim().split('\n') ?? [];
  const body = more.join('\n').trim();
  return (
    <section aria-label={`Commit ${id.slice(0, 8)}`} className="flex min-h-0 flex-1 flex-col">
      <Toolbar label="Commit">
        <IconButton
          label="Back to the history"
          className="-ml-1 size-7"
          onClick={() => {
            go({ view: 'history', repository });
          }}
        >
          <ArrowLeft aria-hidden />
        </IconButton>
        <code className="font-mono text-xs">{id.slice(0, 8)}</code>
        <CopyButton value={id} label="Copy the commit" says />
        <span className="flex-1" />
        <LayoutToggle />
        <WrapToggle />
      </Toolbar>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {!data ? (
          answer.isError ? (
            <Failed title="The commit could not be read" query={answer} />
          ) : (
            <LoadingRows label="Reading the commit" />
          )
        ) : (
          <>
            <div className="grid gap-2 border-b border-border p-3">
              <h3 className="text-sm font-semibold wrap-anywhere">{data.commit.subject}</h3>
              {body !== '' && (
                <p className="text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground">{body}</p>
              )}
              <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{data.commit.author}</span>
                <RelativeTime value={data.commit.at} />
                {data.commit.parents.map((parent, index) => (
                  <button
                    key={parent}
                    type="button"
                    className="touch-target relative rounded-sm underline-offset-4 hover:underline"
                    onClick={() => {
                      go({ view: 'history', repository, commit: parent });
                    }}
                  >
                    {index === 0 ? 'Parent' : 'Merged'}{' '}
                    <code className="font-mono">{parent.slice(0, 8)}</code>
                  </button>
                ))}
              </p>
            </div>
            {data.total === 0 ? (
              <Quiet>No file changed.</Quiet>
            ) : (
              <ComparedFiles
                repository={repository}
                range={{ kind: 'commit', commit: id }}
                files={data.files}
                total={data.total}
                path={place.path}
              />
            )}
          </>
        )}
      </div>
    </section>
  );
}
