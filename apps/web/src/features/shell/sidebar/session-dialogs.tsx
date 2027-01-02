import { type Session, UpdateSession } from '@yoke/contracts';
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
import { useDeleteSession, useEndSession } from '../../../api/queries.ts';

const TITLE_LIMIT = UpdateSession.shape.title.unwrap().maxLength ?? undefined;

interface SessionDialogProps {
  session: Session;
  onClose: () => void;
  /** Called once the dialog is gone, to put the focus where it belongs. */
  onFocusBack: () => void;
}

/** The list shows the new title at once, so the dialog does not wait for the server. */
export function RenameSessionDialog({
  session,
  onClose,
  onFocusBack,
  onSave,
}: SessionDialogProps & { onSave: (title: string) => void }) {
  const [value, setValue] = useState(session.title);
  const title = value.trim();
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    // React passes events of a dialog on to where it was opened from.
    event.stopPropagation();
    if (title === '') return;
    if (title !== session.title) onSave(title);
    onClose();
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
            <Button type="submit" disabled={title === ''}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ArchiveSessionDialog({
  session,
  onClose,
  onFocusBack,
  onArchive,
}: SessionDialogProps & { onArchive: () => void }) {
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
            “{session.title}” leaves the open sessions. The conversation is kept: you find it under All
            sessions, Archived, and can reopen it there.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction
            variant="default"
            onClick={(event) => {
              // Whoever archives closes it, because the focus then goes to another row.
              event.preventDefault();
              onArchive();
            }}
          >
            Archive
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** It stays until the server has answered, because there is no way back. */
export function EndSessionDialog({
  org,
  session,
  onClose,
  onFocusBack,
  onEnded,
}: SessionDialogProps & { org: string; onEnded: (session: Session) => void }) {
  const end = useEndSession(org, session.id);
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
          <AlertDialogTitle>End this session?</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            “{session.title}”: the machine and its disk are destroyed, with everything on them that was not
            pushed or exported. The conversation is kept and archived. Reopen it to continue on a new machine.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {end.isError && (
          <Alert variant="destructive" title="The session was not ended">
            {errorMessage(end.error)}
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction
            loading={end.isPending}
            onClick={(event) => {
              event.preventDefault();
              end.mutate(undefined, { onSuccess: onEnded });
            }}
          >
            End session
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** It stays until the server has answered, because there is no way back. */
export function DeleteSessionDialog({
  org,
  session,
  onClose,
  onFocusBack,
  onDeleted,
}: SessionDialogProps & { org: string; onDeleted: () => void }) {
  const remove = useDeleteSession(org);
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
          <AlertDialogTitle>Delete this session?</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            “{session.title}”: the conversation and its files are deleted, and the machine is removed with
            everything on it that was not pushed or exported. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {remove.isError && (
          <Alert variant="destructive" title="The session was not deleted">
            {errorMessage(remove.error)}
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction
            loading={remove.isPending}
            onClick={(event) => {
              event.preventDefault();
              remove.mutate(session.id, { onSuccess: onDeleted });
            }}
          >
            Delete session
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
