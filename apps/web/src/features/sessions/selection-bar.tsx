import type { SessionListItem } from '@yoke/contracts';
import {
  Alert,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Checkbox,
  IconButton,
  LoadingLine,
} from '@yoke/ui';
import { Archive, ArchiveRestore, type LucideIcon, Pin, PinOff, Power, Trash2, X } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { SessionNotDeleted, type SessionsChange, useChangeSessions } from '../../api/queries.ts';
import { sessionAccess } from '../../lib/access.ts';
import { useOrg } from '../shell/org-context.ts';
import { changeObstacle } from './session-actions.ts';

const count = (sessions: readonly unknown[]) =>
  sessions.length === 1 ? '1 session' : `${String(sessions.length)} sessions`;

interface Words {
  icon: LucideIcon;
  verb: string;
  doing: string;
  done: string;
  /** What the question says about it. */
  meaning: string;
  undo?: SessionsChange;
}

const WORDS: Record<SessionsChange, Words> = {
  pin: {
    ...{ icon: Pin, verb: 'Pin', doing: 'Pinning', done: 'pinned', undo: 'unpin' },
    meaning: 'They stay at the top of your list. Nobody else sees that.',
  },
  unpin: {
    ...{ icon: PinOff, verb: 'Unpin', doing: 'Unpinning', done: 'unpinned', undo: 'pin' },
    meaning: 'They go back to their place in your list.',
  },
  archive: {
    ...{ icon: Archive, verb: 'Archive', doing: 'Archiving', done: 'archived', undo: 'reopen' },
    meaning: 'They leave the open sessions. The conversations are kept, and you can reopen them.',
  },
  reopen: {
    ...{ icon: ArchiveRestore, verb: 'Reopen', doing: 'Reopening', done: 'reopened', undo: 'archive' },
    meaning: 'They are among the open sessions again.',
  },
  end: {
    ...{ icon: Power, verb: 'End', doing: 'Ending', done: 'ended' },
    meaning:
      'Their machines and disks are destroyed, with everything on them that was not pushed or exported. The conversations are kept and archived. Reopen one to continue on a new machine.',
  },
  delete: {
    ...{ icon: Trash2, verb: 'Delete', doing: 'Deleting', done: 'deleted' },
    meaning:
      'The conversations and their files are deleted, and the machines are removed with everything on them that was not pushed or exported. This cannot be undone.',
  },
};

const reasonOf = (error: unknown) =>
  error instanceof SessionNotDeleted ? 'You may not delete it, or it is gone already.' : errorMessage(error);

interface Refusal {
  session: SessionListItem;
  reason: string;
}

interface Result {
  change: SessionsChange;
  changed: SessionListItem[];
  refusals: Refusal[];
}

export interface SelectionBarProps {
  /** The rows on the screen. */
  items: readonly SessionListItem[];
  selected: readonly SessionListItem[];
  onSelect: (sessions: readonly SessionListItem[]) => void;
  /** Reads every page of the list. Undefined: this is the only one. */
  readAll: (() => Promise<readonly SessionListItem[]>) | undefined;
  /** Whether the list has the archived ones. */
  archived: boolean;
  onDone: () => void;
}

/** What can be done with the chosen sessions at once, and how it went. */
export function SelectionBar({ items, selected, onSelect, readAll, archived, onDone }: SelectionBarProps) {
  const { slug, me, organization } = useOrg();
  const changeSessions = useChangeSessions(slug);
  const [asked, setAsked] = useState<SessionsChange | null>(null);
  const [running, setRunning] = useState<{ change: SessionsChange; done: number; of: number } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [reading, setReading] = useState<'not' | 'now' | 'failed'>('not');
  const chosen = new Set(selected.map(({ id }) => id));
  const isPageChosen = items.length > 0 && items.every(({ id }) => chosen.has(id));
  const chooseAll = async () => {
    if (!readAll || reading === 'now') return;
    setReading('now');
    try {
      onSelect(await readAll());
      setReading('not');
    } catch {
      setReading('failed');
    }
  };

  const obstacle = (change: SessionsChange, session: SessionListItem) =>
    changeObstacle(change, session, sessionAccess(organization.role, me.user.id, session));
  const possible = (change: SessionsChange) =>
    selected.filter((session) => obstacle(change, session) === null);

  const run = async (change: SessionsChange, sessions: readonly SessionListItem[], refusals: Refusal[]) => {
    const of = sessions.length;
    setResult(null);
    setRunning({ change, done: 0, of });
    const { changed, refused } = await changeSessions.mutateAsync({
      change,
      sessions,
      onProgress: (done) => {
        setRunning({ change, done, of });
      },
    });
    const failed = refused.map(({ session, error }) => ({ session, reason: reasonOf(error) }));
    const all = [...failed, ...refusals];
    setRunning(null);
    setAsked(null);
    setResult({ change, changed, refusals: all });
    // What is left can be tried again.
    onSelect(all.map(({ session }) => session));
  };
  const confirm = (change: SessionsChange) => {
    const refusals = selected.flatMap((session) => {
      const reason = obstacle(change, session);
      return reason === null ? [] : { session, reason };
    });
    void run(change, possible(change), refusals);
  };

  const isPinned = selected.length > 0 && selected.every(({ pinned }) => pinned);
  const offered: SessionsChange[] = [
    isPinned ? 'unpin' : 'pin',
    archived ? 'reopen' : 'archive',
    'end',
    'delete',
  ];
  const progress = running && (
    <LoadingLine
      detail={
        <span className="shrink-0 tabular-nums">
          {running.done} of {running.of}
        </span>
      }
    >
      {`${WORDS[running.change].doing} ${running.of === 1 ? 'the session' : 'the sessions'}`}
    </LoadingLine>
  );
  return (
    <section
      aria-label="Selected sessions"
      className={[
        'sticky bottom-0 z-(--z-sticky) grid gap-3 border-t border-border bg-background py-3',
        // On a phone it covers the padding of the page, as the bar of a form does, and stays above the edge.
        'max-md:-mx-gutter max-md:-mb-[calc(--spacing(6)+env(safe-area-inset-bottom))] max-md:px-gutter',
        'max-md:pb-[calc(--spacing(3)+env(safe-area-inset-bottom))]',
      ].join(' ')}
    >
      {asked === null && progress}
      {result && (
        <ResultLine
          result={result}
          onUndo={(change) => {
            void run(change, result.changed, []);
          }}
          onDismiss={() => {
            setResult(null);
          }}
        />
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex items-center gap-2 text-sm pointer-coarse:min-h-11">
          <Checkbox
            checked={selected.length === 0 ? false : isPageChosen || 'indeterminate'}
            disabled={items.length === 0}
            onCheckedChange={() => {
              onSelect(isPageChosen ? [] : items);
            }}
          />
          Select all shown
        </label>
        <p role="status" className="text-sm text-muted-foreground tabular-nums">
          {selected.length} selected
        </p>
        {readAll && (
          <Button
            variant="link"
            size="sm"
            className="h-auto px-0 pointer-coarse:min-h-11"
            loading={reading === 'now'}
            aria-disabled={running !== null}
            onClick={() => {
              if (running === null) void chooseAll();
            }}
          >
            {reading === 'failed' ? 'Could not read every page. Try again' : 'Select all on every page'}
          </Button>
        )}
        <IconButton label="Stop selecting" className="size-8 max-sm:ml-auto sm:order-1" onClick={onDone}>
          <X aria-hidden />
        </IconButton>
        <div className="flex gap-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2 sm:ml-auto">
          {offered.map((change) => {
            const { icon: Icon, verb } = WORDS[change];
            const isPossible = running === null && possible(change).length > 0;
            return (
              <Button
                key={change}
                variant="outline"
                size="sm"
                className="pointer-coarse:h-11"
                // Not `disabled`, which would lose the focus when the last session is done.
                aria-disabled={!isPossible}
                onClick={() => {
                  if (isPossible) setAsked(change);
                }}
              >
                <Icon aria-hidden />
                {verb}
              </Button>
            );
          })}
        </div>
      </div>
      {asked && (
        <Question
          change={asked}
          possible={possible(asked)}
          leftOut={selected.length - possible(asked).length}
          progress={progress}
          onCancel={() => {
            setAsked(null);
          }}
          onConfirm={() => {
            confirm(asked);
          }}
        />
      )}
    </section>
  );
}

function Question({
  change,
  possible,
  leftOut,
  progress,
  onCancel,
  onConfirm,
}: {
  change: SessionsChange;
  possible: readonly SessionListItem[];
  leftOut: number;
  progress: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { verb, meaning, done } = WORDS[change];
  const isRunning = progress !== null;
  // The list changes while the work goes on, and the question stays the one that was answered.
  const [asked] = useState({
    title: `${verb} ${count(possible)}?`,
    button: `${verb} ${count(possible)}`,
    leftOut,
  });
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !isRunning) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{asked.title}</AlertDialogTitle>
          <AlertDialogDescription>
            {meaning}
            {asked.leftOut > 0 &&
              ` ${String(asked.leftOut)} of your selection cannot be ${done} and will be left out.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {progress}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isRunning}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant={change === 'end' || change === 'delete' ? 'destructive' : 'default'}
            loading={isRunning}
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            {asked.button}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ResultLine({
  result: { change, changed, refusals },
  onUndo,
  onDismiss,
}: {
  result: Result;
  onUndo: (change: SessionsChange) => void;
  onDismiss: () => void;
}) {
  const { done, undo } = WORDS[change];
  const isWhole = refusals.length === 0;
  return (
    <Alert
      variant={isWhole ? 'success' : 'warning'}
      className="py-3"
      title={
        isWhole ? `${count(changed)} ${done}` : `${count(changed)} ${done}, ${String(refusals.length)} not`
      }
      action={
        <div className="flex gap-2">
          {undo && changed.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                onUndo(undo);
              }}
            >
              Undo
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      }
    >
      {!isWhole && (
        // It scrolls when there are many, which has to work without a mouse.
        <ul tabIndex={0} aria-label="Left as they were" className="grid max-h-32 gap-1 overflow-y-auto">
          {refusals.map(({ session, reason }) => (
            <li key={session.id} className="wrap-anywhere">
              “{session.title}”: {reason}
            </li>
          ))}
        </ul>
      )}
    </Alert>
  );
}
