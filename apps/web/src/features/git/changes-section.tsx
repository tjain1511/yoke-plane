import type {
  PullRequest,
  RepositoryChanges,
  Session,
  SessionRepository,
  SessionRepositoryView,
} from '@yoke/contracts';
import { Alert, BusyMark, Button, IconButton, Skeleton } from '@yoke/ui';
import {
  ArrowUpFromLine,
  Files,
  FolderGit2,
  GitCommitHorizontal,
  GitPullRequest,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useRefreshPullRequest, useRepositoryAction, useSessionRepository } from '../../api/git-queries.ts';
import type { RepositoryPlace } from '../../api/git.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { sentence } from '../../lib/format.ts';
import { DetailsSection } from '../chat/details-section.tsx';
import { useOpenWorkspace } from '../workspace/open-workspace.ts';
import { ChangedFiles } from './changed-files.tsx';
import { CommitDialog, OutcomeAlert, PullRequestDialog } from './change-dialogs.tsx';
import { CHECKS, PullRequestBadge } from './pull-request-badge.tsx';
import { counted, repositoriesOf } from './repositories.ts';

interface ChangesSectionProps {
  org: string;
  session: Session;
  access: SessionAccess;
  /** Whether a turn is queued, running or waiting for an approval. */
  isBusy: boolean;
  /** Changes with every event about the repository, also of another page. */
  repositorySeq: number;
}

/** What the session changed in its repositories, and for its owner the way from there to pull requests. */
export function ChangesSection(props: ChangesSectionProps) {
  const repositories = repositoriesOf(props.session);
  const ready = repositories.filter(({ status }) => status === 'ready');
  if (ready.length === 0) return null;
  return (
    <DetailsSection title="Changes">
      {repositories.length === 1
        ? ready.map((repository) => (
            <Repository key={repository.fullName} {...props} repository={repository} />
          ))
        : ready.map((repository) => (
            <NamedRepository key={repository.id ?? repository.fullName} {...props} repository={repository} />
          ))}
    </DetailsSection>
  );
}

interface RepositoryProps extends ChangesSectionProps {
  repository: SessionRepository;
}

function NamedRepository(props: RepositoryProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="grid grid-cols-1 gap-3 not-last:pb-2">
      <h3 id={headingId} className="flex items-start gap-2 font-medium">
        <FolderGit2 aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 wrap-anywhere">{props.repository.fullName}</span>
      </h3>
      <Repository {...props} />
    </section>
  );
}

function Repository({ org, session, access, isBusy, repositorySeq, repository }: RepositoryProps) {
  const { machine } = session;
  const sessionId = session.id;
  const repositoryId = repository.id;
  const work = useSessionRepository(org, { sessionId, repositoryId }, repositorySeq);
  const canChange = access === 'write' && session.status === 'open';
  const { mutate: refreshPullRequest } = useRefreshPullRequest(org, { sessionId, repositoryId });
  const isOpen = repository.pullRequest?.state === 'open';
  // When the page opens and after each turn. The API asks the host at most every few seconds.
  useEffect(() => {
    if (canChange && isOpen && !isBusy) refreshPullRequest();
  }, [canChange, isOpen, isBusy, refreshPullRequest]);

  return work.data ? (
    <Work
      org={org}
      place={{ sessionId, repositoryId }}
      view={work.data}
      canChange={canChange}
      isBusy={isBusy}
      isRunning={machine?.status === 'running'}
    />
  ) : work.isError ? (
    <Alert variant="destructive" title="The changes could not be loaded">
      {errorMessage(work.error)}
    </Alert>
  ) : (
    <div role="status" className="grid gap-2">
      <span className="sr-only">Loading the changes</span>
      <Skeleton className="w-2/3" />
      <Skeleton className="w-1/2" />
    </div>
  );
}

interface WorkProps {
  org: string;
  place: RepositoryPlace;
  view: SessionRepositoryView;
  canChange: boolean;
  isBusy: boolean;
  isRunning: boolean;
}

function Work({ org, place, view, canChange, isBusy, isRunning }: WorkProps) {
  const { changes, repository, pullRequestName } = view;
  const action = useRepositoryAction(org, place);
  const openWorkspace = useOpenWorkspace();
  const [dialog, setDialog] = useState<'commit' | 'pull_request' | null>(null);
  const pullRequest = repository.pullRequest ?? null;
  const next = changes && nextSteps(changes, pullRequest);
  const obstacle = !isRunning
    ? 'The machine is not running. The next message starts it.'
    : isBusy
      ? 'Committing and pushing wait until the agent is done.'
      : null;
  // With an address that anybody can clone there is nothing to sign in with.
  const cannotPush =
    repository.accountId === null
      ? 'Pushing needs a git account, and this session has none. Connect one and start a session with it.'
      : null;
  const reasons = next && [
    (next.commit || next.push) && obstacle,
    (next.push || next.pullRequest) && cannotPush,
  ];
  const run = (kind: 'refresh' | 'push') => {
    action.mutate({ action: { kind }, idempotencyKey: crypto.randomUUID() });
  };
  const doing = action.isPending ? action.variables.action.kind : null;
  const close = () => {
    setDialog(null);
  };
  return (
    <>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {changes ? (
            <Summary changes={changes} />
          ) : (
            <p className="text-muted-foreground">Nothing changed yet.</p>
          )}
        </div>
        {canChange && isRunning && (
          <IconButton
            label="Look at the changes again"
            className="-my-1 size-7 [&_svg]:size-3.5"
            disabled={action.isPending}
            onClick={() => {
              run('refresh');
            }}
          >
            {doing === 'refresh' ? <BusyMark /> : <RefreshCw aria-hidden />}
          </IconButton>
        )}
      </div>
      {changes && changes.files.length > 0 && (
        <ChangedFiles org={org} place={place} changes={changes} canLook={canChange && isRunning} />
      )}
      {openWorkspace && canChange && isRunning && (
        <Button
          size="sm"
          variant="ghost"
          className="-ml-2 justify-self-start px-2 text-muted-foreground"
          onClick={() => {
            openWorkspace({ view: 'changes', repository: repository.directory ?? undefined });
          }}
        >
          <Files aria-hidden />
          Read them side by side
        </Button>
      )}
      {pullRequest && <PullRequestLine pullRequest={pullRequest} />}
      {canChange && next && (next.commit || next.push || next.pullRequest) && (
        <div className="grid gap-2">
          <div className="flex flex-wrap gap-2">
            {next.commit && (
              <Button
                size="sm"
                variant="outline"
                disabled={obstacle !== null || action.isPending}
                onClick={() => {
                  setDialog('commit');
                }}
              >
                <GitCommitHorizontal aria-hidden />
                Commit
              </Button>
            )}
            {next.push && (
              <Button
                size="sm"
                variant="outline"
                disabled={obstacle !== null || cannotPush !== null || (action.isPending && doing !== 'push')}
                loading={doing === 'push'}
                onClick={() => {
                  run('push');
                }}
              >
                <ArrowUpFromLine aria-hidden />
                Push
              </Button>
            )}
            {next.pullRequest && (
              <Button
                size="sm"
                variant="outline"
                disabled={cannotPush !== null}
                onClick={() => {
                  setDialog('pull_request');
                }}
              >
                <GitPullRequest aria-hidden />
                Open {pullRequestName}
              </Button>
            )}
          </div>
          {reasons?.map(
            (reason) =>
              reason && (
                <p key={reason} className="text-xs text-muted-foreground">
                  {reason}
                </p>
              ),
          )}
        </div>
      )}
      <OutcomeAlert title="This did not work" outcome={action.data} error={action.error} />
      {dialog === 'commit' && changes && (
        <CommitDialog org={org} place={place} view={view} changes={changes} onClose={close} />
      )}
      {dialog === 'pull_request' && <PullRequestDialog org={org} place={place} view={view} onClose={close} />}
    </>
  );
}

/** What there is to do. Nothing on the base branch: the platform does not write there. */
function nextSteps({ branch, base, published, counts }: RepositoryChanges, pullRequest: PullRequest | null) {
  const isOwn = branch !== null && branch !== base;
  return {
    commit: isOwn && counts.uncommitted > 0,
    push: isOwn && counts.unpushed > 0,
    pullRequest:
      isOwn &&
      published &&
      counts.ahead > 0 &&
      !(pullRequest?.state === 'open' && pullRequest.head === branch),
  };
}

function Summary({ changes }: { changes: RepositoryChanges }) {
  const { base, counts, published } = changes;
  const { files, additions, deletions, uncommitted, ahead, behind, unpushed } = counts;
  const facts = [
    uncommitted > 0 && `${counted(uncommitted, 'file')} not committed`,
    ahead > 0 && `${counted(ahead, 'commit')} ahead of ${base ?? 'the base'}`,
    behind > 0 && `${String(behind)} behind`,
    unpushed > 0 ? `${String(unpushed)} not pushed` : published && ahead > 0 && 'all pushed',
  ].filter((fact) => fact !== false);
  return (
    <div className="grid gap-1">
      <p>
        {files === 0 ? (
          'No changes'
        ) : (
          <>
            {counted(files, 'file')} <Lines additions={additions} deletions={deletions} />
          </>
        )}
      </p>
      {facts.length > 0 && (
        <p className="text-xs text-muted-foreground wrap-anywhere">{sentence(facts.join(', '))}</p>
      )}
    </div>
  );
}

export function Lines({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="text-xs whitespace-nowrap tabular-nums">
      <span className="text-success">
        <span className="sr-only">{additions} lines added</span>
        <span aria-hidden>+{additions}</span>
      </span>{' '}
      <span className="text-destructive">
        <span className="sr-only">{deletions} removed</span>
        <span aria-hidden>−{deletions}</span>
      </span>
    </span>
  );
}

export function PullRequestLine({ pullRequest }: { pullRequest: PullRequest }) {
  const { title, url, state, checks } = pullRequest;
  return (
    <div className="grid justify-items-start gap-1.5 rounded-lg border border-border p-3">
      <PullRequestBadge pullRequest={pullRequest} />
      <a
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        className="touch-target relative rounded-sm underline-offset-4 wrap-anywhere hover:underline"
      >
        {title}
      </a>
      {state === 'open' && checks !== null && (
        <p className="text-xs text-muted-foreground">{CHECKS[checks]}</p>
      )}
    </div>
  );
}
