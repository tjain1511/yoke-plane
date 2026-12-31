import type {
  PullRequest,
  RepositoryChanges,
  Session,
  SessionRepository,
  SessionRepositoryView,
} from '@yoke/contracts';
import { Alert, BusyMark, Button, IconButton, Skeleton } from '@yoke/ui';
import { ArrowUpFromLine, GitCommitHorizontal, GitPullRequest, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useRepositoryAction, useSessionRepository } from '../../api/git-queries.ts';
import type { RepositoryPlace } from '../../api/git.ts';
import { useRefreshWorkspace } from '../../api/workspace-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { sentence } from '../../lib/format.ts';
import { WhenRunning } from '../panel/machine-notice.tsx';
import { ChangedFiles } from './changed-files.tsx';
import { CommitDialog, OutcomeAlert, PullRequestDialog } from './change-dialogs.tsx';
import { CHECKS, PullRequestBadge } from './pull-request-badge.tsx';
import { counted } from './repositories.ts';

interface RepositoryWorkProps {
  org: string;
  session: Session;
  access: SessionAccess;
  /** Whether a turn is queued, running or waiting for an approval. */
  isBusy: boolean;
  /** Changes with every event about the repository, also of another page. */
  repositorySeq: number;
  repository: SessionRepository;
  /** With the files that the platform remembers, for when the machine cannot compare them. */
  withFiles?: boolean;
}

/** What the session changed in a repository, and for its owner the way from there to a pull request. */
export function RepositoryWork({
  org,
  session,
  access,
  isBusy,
  repositorySeq,
  repository,
  withFiles = false,
}: RepositoryWorkProps) {
  const place = { sessionId: session.id, repositoryId: repository.id };
  const work = useSessionRepository(org, place, repositorySeq);
  return work.data ? (
    <Work
      org={org}
      place={place}
      view={work.data}
      canChange={access === 'write' && session.status === 'open'}
      isBusy={isBusy}
      isRunning={session.machine?.status === 'running'}
      withFiles={withFiles}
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
  withFiles: boolean;
}

function Work({ org, place, view, canChange, isBusy, isRunning, withFiles }: WorkProps) {
  const { changes, repository, pullRequestName } = view;
  const action = useRepositoryAction(org, place);
  const refreshFiles = useRefreshWorkspace(org, place.sessionId);
  const [dialog, setDialog] = useState<'commit' | 'pull_request' | null>(null);
  const pullRequest = repository.pullRequest ?? null;
  const next = changes && nextSteps(changes, pullRequest);
  const isWaiting = isRunning && isBusy;
  const cannotNow = !isRunning || isBusy;
  // With an address that anybody can clone there is nothing to sign in with.
  const cannotPush =
    repository.accountId === null
      ? 'Pushing needs a git account, and this session has none. Connect one and start a session with it.'
      : null;
  const reasons = next && [
    (next.commit || next.push) && isWaiting && 'Committing and pushing wait until the agent is done.',
    (next.push || next.pullRequest) && cannotPush,
  ];
  const run = (kind: 'refresh' | 'push') => {
    action.mutate(
      { action: { kind }, idempotencyKey: crypto.randomUUID() },
      { onSettled: () => void refreshFiles() },
    );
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
            <Summary changes={changes} withFiles={withFiles} />
          ) : (
            <p className="text-muted-foreground">Nothing changed yet.</p>
          )}
        </div>
        {pullRequest && (
          <a
            href={pullRequest.url}
            target="_blank"
            rel="noreferrer noopener"
            title={pullRequest.title}
            className="touch-target relative shrink-0 rounded-md"
          >
            <PullRequestBadge pullRequest={pullRequest} />
          </a>
        )}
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
      {withFiles && changes && changes.files.length > 0 && (
        <ChangedFiles org={org} place={place} changes={changes} canLook={canChange && isRunning} />
      )}
      {canChange && next && (next.commit || next.push || next.pullRequest) && (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {next.commit && (
              <Button
                size="sm"
                variant="outline"
                disabled={cannotNow || action.isPending}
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
                disabled={cannotNow || cannotPush !== null || (action.isPending && doing !== 'push')}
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
            {!isRunning && (next.commit || next.push) && <WhenRunning />}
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

/** Where the work stands. How many files changed is only here when they are not listed below with a sum. */
function Summary({ changes, withFiles }: { changes: RepositoryChanges; withFiles: boolean }) {
  const { base, counts, published } = changes;
  const { files, additions, deletions, uncommitted, ahead, behind, unpushed } = counts;
  const facts = [
    uncommitted > 0 && `${counted(uncommitted, 'file')} not committed`,
    ahead > 0 && `${counted(ahead, 'commit')} ahead of ${base ?? 'the base'}`,
    behind > 0 && `${String(behind)} behind`,
    unpushed > 0 ? `${String(unpushed)} not pushed` : published && ahead > 0 && 'all pushed',
  ].filter((fact) => fact !== false);
  if (!withFiles) {
    return (
      <p className="wrap-anywhere">
        {facts.length > 0 ? sentence(facts.join(', ')) : 'There is nothing to commit or to push.'}
      </p>
    );
  }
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
    <div className="grid justify-items-start gap-1.5 text-sm">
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
