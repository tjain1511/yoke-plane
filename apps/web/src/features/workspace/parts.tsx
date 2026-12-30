import type { ComparedFile, GitMark } from '@yoke/contracts';
import { Button, cn, ErrorState, Skeleton } from '@yoke/ui';
import { MonitorOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { useWorkspaceContext } from './workspace-context.ts';
import { UNAVAILABLE, workspaceError } from './workspace-texts.ts';

/** The shapes of a list. */
export function LoadingRows({
  label,
  rows = 6,
  className,
}: {
  label: string;
  rows?: number;
  className?: string;
}) {
  return (
    <div role="status" className={cn('grid gap-3 p-4', className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, row) => (
        <Skeleton key={row} className={cn('h-4', ['w-2/3', 'w-1/2', 'w-3/4'][row % 3])} />
      ))}
    </div>
  );
}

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

/** In place of what only the machine knows, while it cannot be asked. */
export function Unavailable() {
  const { outputs, go } = useWorkspaceContext();
  const { reason } = outputs.files;
  const { title, text } = UNAVAILABLE[reason ?? 'no_machine'];
  return (
    <div role="status" className="m-4 flex flex-col items-center gap-4 px-6 py-12 text-center">
      <MonitorOff aria-hidden className="size-6 text-muted-foreground" />
      <div className="grid max-w-sm gap-1.5">
        <h3 className="text-base font-semibold">{title}</h3>
        <p className="text-sm text-muted-foreground">{text}</p>
      </div>
      <Button
        variant="outline"
        onClick={() => {
          go({ view: 'outputs' });
        }}
      >
        Show the outputs
      </Button>
    </div>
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
      <span aria-hidden>{letter}</span>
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
