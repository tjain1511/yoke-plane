import { type SessionListItem, UpdateSession } from '@yoke/contracts';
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
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from '@yoke/ui';
import { type SubmitEvent, useState } from 'react';
import { errorMessage } from '../../../api/api-error.ts';
import { useUpdateSession } from '../../../api/queries.ts';
import { useOrg } from '../org-context.ts';

const TITLE_LIMIT = UpdateSession.shape.title.unwrap().maxLength ?? undefined;

interface SessionDialogProps {
  session: SessionListItem;
  onClose: (isChanged?: boolean) => void;
  /** Called once the dialog is gone, to put the focus where it belongs. */
  onFocusBack: () => void;
}

export function RenameSessionDialog({ session, onClose, onFocusBack }: SessionDialogProps) {
  const { slug } = useOrg();
  const update = useUpdateSession(slug, session.id);
  const [value, setValue] = useState(session.title);
  const title = value.trim();
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    // React passes events of a dialog on to where it was opened from.
    event.stopPropagation();
    if (title === '' || update.isPending) return;
    if (title === session.title) onClose();
    else
      update.mutate(
        { title },
        {
          onSuccess: () => {
            onClose(true);
          },
        },
      );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onFocusBack();
        }}
      >
        <DialogHeader>
          <DialogTitle>Rename session</DialogTitle>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={submit}>
          {update.isError && (
            <Alert variant="destructive" title="The session was not renamed">
              {errorMessage(update.error)}
            </Alert>
          )}
          <Input
            aria-label="Title"
            value={value}
            maxLength={TITLE_LIMIT}
            onFocus={(event) => {
              event.target.select();
            }}
            onChange={(event) => {
              setValue(event.target.value);
            }}
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button type="submit" loading={update.isPending} disabled={title === ''}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ArchiveSessionDialog({ session, onClose, onFocusBack }: SessionDialogProps) {
  const { slug } = useOrg();
  const update = useUpdateSession(slug, session.id);
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onFocusBack();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Archive this session?</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            “{session.title}” leaves this list. The conversation is kept: you find it under All sessions, and
            can reopen it there.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {update.isError && (
          <Alert variant="destructive" title="The session was not archived">
            {errorMessage(update.error)}
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction
            variant="default"
            loading={update.isPending}
            onClick={(event) => {
              event.preventDefault();
              update.mutate(
                { status: 'archived' },
                {
                  onSuccess: () => {
                    onClose(true);
                  },
                },
              );
            }}
          >
            Archive
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
