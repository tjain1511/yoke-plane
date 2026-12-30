import type { PullRequest, RepositoryChanges, Session, SessionRepositoryView } from '@yoke/contracts';
import { Alert, Button, IconButton, Skeleton } from '@yoke/ui';
import { ArrowUpFromLine, Files, GitCommitHorizontal, GitPullRequest, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useRefreshPullRequest, useRepositoryAction, useSessionRepository } from '../../api/git-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { sentence } from '../../lib/format.ts';
import { DetailsSection } from '../chat/details-section.tsx';
import { useOpenWorkspace } from '../workspace/open-workspace.ts';
import { ChangedFiles } from './changed-files.tsx';
import { CommitDialog, OutcomeAlert, PullRequestDialog } from './change-dialogs.tsx';
import { CHECKS, PullRequestBadge } from './pull-request-badge.tsx';
import { counted } from './repositories.ts';

interface ChangesSectionProps {
  org: string;
  session: Session;
  access: SessionAccess;
  /** Whether a turn is queued, running or waiting for an approval. */
  isBusy: boolean;
  /** Changes with every event about the repository, also of another page. */
  repositorySeq: number;
}

/** What the session changed in its repository, and for its owner the way from there to a pull request. */
export function ChangesSection(props: ChangesSectionProps) {
  if (props.session.repository?.status !== 'ready') return null;
  return <Section {...props} />;
}

function Section({ org, session, access, isBusy, repositorySeq }: ChangesSectionProps) {
  const { repository, machine } = session;
  const work = useSessionRepository(org, session.id, repositorySeq);
  const canChange = access === 'write' && session.status === 'open';
  const { mutate: refreshPullRequest } = useRefreshPullRequest(org, session.id);
  const isOpen = repository?.pullRequest?.state === 'open';
  // When the page opens and after each turn. The API asks the host at most every few seconds.
  useEffect(() => {
    if (canChange && isOpen && !isBusy) refreshPullRequest();
  }, [canChange, isOpen, isBusy, refreshPullRequest]);

  return (
    <DetailsSection title="Changes">
      {work.data ? (
        <Work
          org={org}
          sessionId={session.id}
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
      )}
    </DetailsSection>
  );
}

interface WorkProps {
  org: string;
  sessionId: string;
  view: SessionRepositoryView;
  canChange: boolean;
  isBusy: boolean;
  isRunning: boolean;
}

function Work({ org, sessionId, view, canChange, isBusy, isRunning }: WorkProps) {
  const { changes, repository, pullRequestName } = view;
  const action = useRepositoryAction(org, sessionId);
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
            <RefreshCw aria-hidden className={doing === 'refresh' ? 'animate-spin' : undefined} />
          </IconButton>
        )}
      </div>
      {changes && changes.files.length > 0 && (
        <ChangedFiles org={org} sessionId={sessionId} changes={changes} canLook={canChange && isRunning} />
      )}
      {openWorkspace && canChange && isRunning && (
        <Button
          size="sm"
          variant="ghost"
          className="-ml-2 justify-self-start px-2 text-muted-foreground"
          onClick={() => {
            openWorkspace({ view: 'changes' });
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
        <CommitDialog org={org} sessionId={sessionId} view={view} changes={changes} onClose={close} />
      )}
      {dialog === 'pull_request' && (
        <PullRequestDialog org={org} sessionId={sessionId} view={view} onClose={close} />
      )}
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
