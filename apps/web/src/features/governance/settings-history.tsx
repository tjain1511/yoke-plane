import type { SettingsHistoryEntry, SettingView } from '@yoke/contracts';
import {
  Alert,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  ErrorState,
  RadioGroup,
  RadioGroupItem,
  RelativeTime,
  Spinner,
  toast,
} from '@yoke/ui';
import { History } from 'lucide-react';
import { useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import type { SettingsPlace } from '../../api/governance.ts';
import { useRollbackPreview, useRollbackSettings, useSettingsHistory } from '../../api/governance-queries.ts';
import { formatDateTime } from '../../lib/format.ts';
import { useOrg } from '../shell/org-context.ts';
import { PageSkeleton } from '../shell/page-skeleton.tsx';
import { PreviewResult } from './preview-result.tsx';
import { formatEntry, type Names } from './setting-text.ts';

interface HistoryProps {
  place: SettingsPlace;
  names: Names;
  settings: SettingView[];
  canChange: boolean;
}

export function SettingsHistory({ place, names, settings, canChange }: HistoryProps) {
  const { slug, me } = useOrg();
  const history = useSettingsHistory(slug, place);
  const [chosen, setChosen] = useState<SettingsHistoryEntry | null>(null);
  if (history.isPending) return <PageSkeleton />;
  if (!history.data) {
    return (
      <ErrorState
        headingAs="h2"
        title="The history could not be loaded"
        message={errorMessage(history.error)}
        retrying={history.isFetching}
        onRetry={() => {
          void history.refetch();
        }}
      />
    );
  }
  const entries = history.data.pages.flatMap(({ items }) => items);
  if (entries.length === 0) {
    return (
      <EmptyState
        headingAs="h2"
        icon={History}
        title="Nothing was changed yet"
        description="Every change appears here, with who made it and what it was before."
      />
    );
  }
  const titleOf = (key: string) => settings.find((setting) => setting.key === key);
  return (
    <div className="grid grid-cols-1 gap-4">
      <ol aria-label="Changes" className="divide-y divide-border rounded-xl border border-border bg-card">
        {entries.map((entry) => (
          <li key={entry.id} className="flex flex-wrap items-start gap-x-6 gap-y-3 p-4">
            <div className="grid min-w-0 flex-1 basis-64 gap-2">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                <span className="font-medium text-foreground">
                  {entry.actorUserId === me.user.id
                    ? 'You'
                    : (entry.actor?.displayName ?? 'Somebody who is not a member')}
                </span>
                <RelativeTime value={entry.at} />
                {entry.rollbackTo !== null && <Badge variant="outline">Rollback</Badge>}
              </p>
              <dl className="grid gap-2 text-sm">
                {entry.changes.map(({ key, before, after }) => {
                  const setting = titleOf(key);
                  return (
                    setting && (
                      <div key={key} className="grid gap-0.5">
                        <dt className="text-xs text-muted-foreground">{setting.title}</dt>
                        <dd className="wrap-anywhere">
                          {formatEntry(setting, before, names)} <span aria-hidden>→</span>
                          <span className="sr-only">became</span>{' '}
                          <span className="font-medium">{formatEntry(setting, after, names)}</span>
                        </dd>
                      </div>
                    )
                  );
                })}
              </dl>
            </div>
            {canChange && (
              <Button
                variant="outline"
                size="sm"
                aria-label={`Roll back the change of ${formatDateTime(entry.at)}`}
                onClick={() => {
                  setChosen(entry);
                }}
              >
                Roll back
              </Button>
            )}
          </li>
        ))}
      </ol>
      {history.hasNextPage && (
        <Button
          variant="outline"
          className="justify-self-center"
          loading={history.isFetchingNextPage}
          onClick={() => {
            void history.fetchNextPage();
          }}
        >
          Show older changes
        </Button>
      )}
      {history.isFetchNextPageError && (
        <Alert variant="destructive" title="Older changes could not be loaded">
          {errorMessage(history.error)}
        </Alert>
      )}
      {chosen && (
        <RollbackDialog
          entry={chosen}
          entries={entries}
          place={place}
          names={names}
          settings={settings}
          onClose={() => {
            setChosen(null);
          }}
        />
      )}
    </div>
  );
}

interface RollbackDialogProps extends Omit<HistoryProps, 'canChange'> {
  entry: SettingsHistoryEntry;
  /** Newest first, at least down to `entry`. */
  entries: SettingsHistoryEntry[];
  onClose: () => void;
}

function RollbackDialog({ entry, entries, place, names, settings, onClose }: RollbackDialogProps) {
  const { slug } = useOrg();
  const newer = entries.findIndex(({ id }) => id === entry.id);
  const [to, setTo] = useState<'before' | 'after'>('before');
  const preview = useRollbackPreview(slug, place, { entryId: entry.id, to });
  // Somebody may have put the settings back in the meantime. The API refuses to save nothing.
  const nothing = preview.data?.valid === true && preview.data.affected.length === 0;
  const rollback = useRollbackSettings(slug, place);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Roll back?</DialogTitle>
          <DialogDescription>
            {newer > 0
              ? `${String(newer)} newer ${newer === 1 ? 'change is' : 'changes are'} undone too.`
              : 'This is the latest change. It is undone.'}{' '}
            The rollback is a change of its own, so it can be rolled back as well.
          </DialogDescription>
        </DialogHeader>
        {newer > 0 && (
          <RadioGroup
            aria-label="Back to"
            value={to}
            onValueChange={(value) => {
              setTo(value === 'after' ? 'after' : 'before');
            }}
          >
            <RadioGroupItem value="before" label={`How it was before ${formatDateTime(entry.at)}`} />
            <RadioGroupItem
              value="after"
              label={`How it was after ${formatDateTime(entry.at)}`}
              description="Keeps this change and undoes only the newer ones."
            />
          </RadioGroup>
        )}
        {preview.isPending ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner label={null} />
            Looking up what changes.
          </p>
        ) : nothing ? (
          <p role="status" className="text-sm">
            The settings already are as they were then, so there is nothing to roll back.
          </p>
        ) : preview.data ? (
          <PreviewResult preview={preview.data} settings={settings} names={names} />
        ) : (
          <Alert variant="destructive" title="What changes could not be looked up">
            {errorMessage(preview.error)}
          </Alert>
        )}
        {rollback.isError && (
          <Alert variant="destructive" title="It was not rolled back">
            {errorMessage(rollback.error)}
          </Alert>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={rollback.isPending}
            disabled={preview.data?.valid !== true || nothing}
            onClick={() => {
              rollback.mutate(
                { entryId: entry.id, to },
                {
                  onSuccess: () => {
                    toast({ variant: 'success', title: 'The settings were rolled back' });
                    onClose();
                  },
                },
              );
            }}
          >
            Roll back
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
