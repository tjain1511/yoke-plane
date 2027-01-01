import type { ComparedFile, GitMark } from '@yoke/contracts';
import { Button, cn, ErrorState, LoadingRows as Rows, type LoadingRowsProps } from '@yoke/ui';
import type { ReactNode } from 'react';
import { WakeAction } from '../machine/wake-action.tsx';
import { MachineNotice } from '../panel/machine-notice.tsx';
import { useWorkspaceContext } from './workspace-context.ts';
import { UNAVAILABLE, workspaceError } from './workspace-texts.ts';

/** The shapes of a list, with room around them. */
export const LoadingRows = ({ rows = 6, className, ...props }: LoadingRowsProps) => (
  <Rows rows={rows} className={cn('p-4', className)} {...props} />
);

export function Failed({
  title,
  query,
}: {
  title: string;
  query: { error: unknown; isFetching: boolean; refetch: () => unknown };
}) {
  return (
    <div className="p-4">
      <ErrorState
        title={title}
        message={workspaceError(query.error)}
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    </div>
  );
}

export const Quiet = ({ children }: { children: ReactNode }) => (
  <p className="p-4 text-sm text-muted-foreground">{children}</p>
);

/** Why what only the machine knows is not there, while it cannot be asked. */
export function Unavailable() {
  const { outputs, go } = useWorkspaceContext();
  const { reason } = outputs.files;
  const { title, text } = UNAVAILABLE[reason ?? 'no_machine'];
  return (
    <MachineNotice
      title={title}
      action={
        <div className="mt-1 flex flex-wrap items-start gap-x-4 gap-y-2">
          {(reason === 'machine_paused' || reason === 'no_machine') && <WakeAction />}
          <Button
            size="sm"
            variant="link"
            className="h-auto p-0 text-sm"
            onClick={() => {
              go({ view: 'overview' });
            }}
          >
            Show the artifacts
          </Button>
        </div>
      }
    >
      {text}
    </MachineNotice>
  );
}

type Change = GitMark | ComparedFile['change'];
const LETTERS: Record<Change, { letter: string; name: string; tone: string }> = {
  added: { letter: 'A', name: 'added', tone: 'text-success' },
  untracked: { letter: 'U', name: 'new', tone: 'text-success' },
  modified: { letter: 'M', name: 'modified', tone: 'text-info' },
  renamed: { letter: 'R', name: 'renamed', tone: 'text-info' },
  deleted: { letter: 'D', name: 'deleted', tone: 'text-destructive' },
  conflicted: { letter: 'C', name: 'in conflict', tone: 'text-warning' },
};
export const changeName = (change: Change) => LETTERS[change].name;

export function ChangeLetter({ change }: { change: Change }) {
  const { letter, name, tone } = LETTERS[change];
  return (
    <span className={cn('w-3 shrink-0 font-mono text-xs', tone)} title={name}>
      {/* Not a text of the page: it says nothing that its name does not. */}
      <span aria-hidden data-letter={letter} className="before:content-[attr(data-letter)]" />
      <span className="sr-only">{name} </span>
    </span>
  );
}

/** The bar above what is shown. */
export const Toolbar = ({ children, label }: { children: ReactNode; label: string }) => (
  <div
    role="group"
    aria-label={label}
    className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-1.5"
  >
    {children}
  </div>
);
