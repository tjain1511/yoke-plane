import type { CloneProgress, Session, SessionRepository } from '@yoke/contracts';
import {
  Alert,
  badgeVariants,
  Button,
  Checkbox,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  InfoTip,
  LoadingLine,
} from '@yoke/ui';
import {
  Ellipsis,
  FileDiff,
  FolderGit2,
  FolderPlus,
  GitBranch,
  GitCommitHorizontal,
  RotateCw,
  X,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import {
  useAddRepository,
  useRemoveRepository,
  useRepositoryAction,
  useSessionRepository,
} from '../../api/git-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { useOpenWorkspace } from '../workspace/open-workspace.ts';
import {
  CLONE_PROBLEMS,
  checkedOut,
  choiceOf,
  counted,
  progressText,
  repositoriesOf,
} from './repositories.ts';
import { RepositoryDialog } from './repository-dialog.tsx';
import { useHasGitHost } from './repository-picker.tsx';

interface RepositoryListProps {
  org: string;
  session: Session;
  access: SessionAccess;
  isBusy: boolean;
  /** Changes with every event about the repositories. */
  repositorySeq: number;
  /** How far the clone of one is. */
  progressOf: (repositoryId: string | undefined) => CloneProgress | null;
}

/** What the session works in and what is only on its machine, and for its owner a way to take one away. */
export function RepositoryList({ access, progressOf, ...props }: RepositoryListProps) {
  const { session } = props;
  return (
    <ul aria-label="Repositories" className="grid grid-cols-1 gap-1">
      {repositoriesOf(session).map((repository) => (
        <Repository
          key={repository.id ?? repository.fullName}
          {...props}
          repository={repository}
          canChange={access === 'write' && session.status === 'open'}
          progress={progressText(progressOf(repository.id))}
        />
      ))}
    </ul>
  );
}

function Repository({
  org,
  session,
  repository,
  canChange,
  isBusy,
  repositorySeq,
  progress,
}: Pick<RepositoryListProps, 'org' | 'session' | 'isBusy' | 'repositorySeq'> & {
  repository: SessionRepository;
  canChange: boolean;
  progress: string | null;
}) {
  const [removing, setRemoving] = useState(false);
  const openWorkspace = useOpenWorkspace();
  const { id, fullName, status, url, problem } = repository;
  const at = checkedOut(repository);
  const isCommit = repository.branch === null && repository.commit !== null;
  const At = isCommit ? GitCommitHorizontal : GitBranch;
  return (
    <li className="group/row grid min-w-0 grid-cols-1">
      <div className="flex min-h-9 min-w-0 items-center gap-2 pointer-coarse:min-h-10">
        <FolderGit2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <a
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          title={fullName}
          className="touch-target relative min-w-0 rounded-sm font-medium underline-offset-4 hover:underline"
        >
          <span className="block truncate">{fullName}</span>
        </a>
        {canChange && id !== undefined && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                label={`More for ${fullName}`}
                className="-mr-1.5 ml-auto size-7 text-muted-foreground opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"
              >
                <Ellipsis aria-hidden />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {status === 'ready' && (
                <DropdownMenuItem
                  onSelect={() => {
                    openWorkspace?.({ view: 'changes', repository: repository.directory ?? undefined });
                  }}
                >
                  <FileDiff aria-hidden />
                  Show the changes
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onSelect={() => {
                  setRemoving(true);
                }}
              >
                <X aria-hidden />
                Remove from this session…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 pb-1.5 pl-6">
        {status === 'cloning' ? (
          <LoadingLine
            glyph="cloning"
            className="text-xs"
            detail={progress !== null && <span className="tabular-nums">{progress}</span>}
          >
            Cloning
          </LoadingLine>
        ) : status === 'failed' ? (
          <>
            <p className="text-sm text-destructive">
              {`It could not be cloned. ${CLONE_PROBLEMS[problem ?? 'failed']}`}
            </p>
            {canChange && id !== undefined && <CloneAgain org={org} session={session} repositoryId={id} />}
          </>
        ) : status === 'pending' ? (
          <p className="text-sm text-muted-foreground">Cloned with the next message.</p>
        ) : (
          at !== null && (
            <span className="flex max-w-full min-w-0">
              <span className="sr-only">{isCommit ? 'Commit: ' : 'Branch: '}</span>
              <InfoTip
                className="flex min-w-0 items-center gap-1 bg-border/60 px-1.5 text-muted-foreground hover:text-foreground dark:bg-muted"
                content={<span className="font-mono wrap-anywhere">{at}</span>}
              >
                <At aria-hidden className="size-3 shrink-0" />
                <span className="min-w-0 truncate font-mono text-xs leading-5">{at}</span>
              </InfoTip>
            </span>
          )
        )}
        {status === 'ready' && <Unsaved {...{ org, session, repository, repositorySeq }} />}
      </div>
      {removing && id !== undefined && (
        <RemoveRepository
          {...{ org, session, isBusy, fullName }}
          repositoryId={id}
          onClose={() => {
            setRemoving(false);
          }}
        />
      )}
    </li>
  );
}

/** What would be lost with the machine, and the way to where somebody can commit and push it. */
function Unsaved({
  org,
  session,
  repository,
  repositorySeq,
}: Pick<RepositoryListProps, 'org' | 'session' | 'repositorySeq'> & { repository: SessionRepository }) {
  const place = { sessionId: session.id, repositoryId: repository.id };
  const { data } = useSessionRepository(org, place, repositorySeq);
  const open = useOpenWorkspace();
  const { uncommitted = 0, unpushed = 0 } = data?.changes?.counts ?? {};
  const facts = [
    uncommitted > 0 && `${counted(uncommitted, 'file')} not committed`,
    unpushed > 0 && `${counted(unpushed, 'commit')} not pushed`,
  ].filter((fact) => fact !== false);
  if (facts.length === 0) return null;
  const short = [
    uncommitted > 0 && `${String(uncommitted)} not committed`,
    unpushed > 0 && `${String(unpushed)} not pushed`,
  ].filter((fact) => fact !== false);
  return (
    <button
      type="button"
      aria-label={`Changes of ${repository.fullName}: ${facts.join(', ')}`}
      className={cn(badgeVariants({ variant: 'warning' }), 'touch-target relative hover:bg-warning/20')}
      onClick={() => {
        open?.({ view: 'changes', repository: repository.directory ?? undefined });
      }}
    >
      {short.join(' · ')}
    </button>
  );
}

/** What git on the machine may sign in to, as the settings have it now. Null: nothing, or not known yet. */
export function useGitReach(org: string, session: Session, repositorySeq: number): string | null {
  const repositories = repositoriesOf(session);
  const place = { sessionId: session.id, repositoryId: repositories[0]?.id };
  const { data } = useSessionRepository(org, place, repositorySeq, { enabled: repositories.length > 0 });
  if (data?.access === 'account') return 'Every repository of the git account';
  if (!data || repositories.every(({ accountId }) => accountId === null)) return null;
  return repositories.length === 1 ? 'This repository only' : 'These repositories only';
}

/** Tries a clone again that failed. Without a running machine the next message does. */
export function CloneAgain({
  org,
  session,
  repositoryId,
}: {
  org: string;
  session: Session;
  repositoryId: string;
}) {
  const action = useRepositoryAction(org, { sessionId: session.id, repositoryId });
  if (session.machine?.status !== 'running') {
    return <span className="text-xs text-muted-foreground">The next message tries it again.</span>;
  }
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="justify-self-start"
        loading={action.isPending}
        onClick={() => {
          action.mutate({ action: { kind: 'clone' }, idempotencyKey: crypto.randomUUID() });
        }}
      >
        <RotateCw aria-hidden />
        Clone again
      </Button>
      {action.isError && (
        <Alert variant="destructive" title="That did not work">
          {errorMessage(action.error)}
        </Alert>
      )}
    </>
  );
}

/** Gives a session that is open another repository. `children` draws what opens the dialog. */
export function AddRepository({
  org,
  session,
  children,
  onCloseAutoFocus,
}: {
  org: string;
  session: Session;
  children: (open: () => void) => ReactNode;
  onCloseAutoFocus?: ((event: Event) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const add = useAddRepository(org, session.id);
  const close = () => {
    setOpen(false);
    add.reset();
  };
  return (
    <>
      {children(() => {
        setOpen(true);
      })}
      {open && (
        <RepositoryDialog
          value={null}
          taken={repositoriesOf(session).map(choiceOf)}
          action="Add"
          isPending={add.isPending}
          error={add.error}
          onChoose={(repository) => {
            add.mutate({ repository, idempotencyKey: crypto.randomUUID() }, { onSuccess: close });
          }}
          onClose={close}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      )}
    </>
  );
}

/** The same from the composer, where there is only room for a picture. */
export function AddRepositoryButton({
  org,
  session,
  onCloseAutoFocus,
}: {
  org: string;
  session: Session;
  onCloseAutoFocus: (event: Event) => void;
}) {
  if (!useHasGitHost()) return null;
  return (
    <AddRepository org={org} session={session} onCloseAutoFocus={onCloseAutoFocus}>
      {(open) => (
        <IconButton label="Add repository" className="text-muted-foreground" onClick={open}>
          <FolderPlus aria-hidden />
        </IconButton>
      )}
    </AddRepository>
  );
}

function RemoveRepository({
  org,
  session,
  isBusy,
  repositoryId,
  fullName,
  onClose,
}: Pick<RepositoryListProps, 'org' | 'session' | 'isBusy'> & {
  repositoryId: string;
  fullName: string;
  onClose: () => void;
}) {
  const [deleteFiles, setDeleteFiles] = useState(false);
  const remove = useRemoveRepository(org, session.id);
  const canDelete = session.machine?.status === 'running' && !isBusy;
  return (
    <ConfirmDialog
      title={`Remove ${fullName}?`}
      action="Remove"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onConfirm={() => {
        const files = deleteFiles && canDelete ? 'delete' : 'keep';
        remove.mutate({ repositoryId, files }, { onSuccess: onClose });
      }}
      onClose={onClose}
      extra={
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            disabled={!canDelete}
            checked={deleteFiles && canDelete}
            onCheckedChange={(checked) => {
              setDeleteFiles(checked === true);
            }}
          />
          <span className="grid gap-1">
            Delete its files on the machine too
            <span className="text-xs text-muted-foreground">
              {canDelete
                ? 'What was not pushed is lost then.'
                : 'This needs a running machine, and an agent that is not working.'}
            </span>
          </span>
        </label>
      }
    >
      Git gets no more access to it in this session, at once. What was pushed stays at the git host.
    </ConfirmDialog>
  );
}
