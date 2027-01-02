import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
} from '@yoke/ui';
import { type ReactNode, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { sentence } from '../../lib/format.ts';

export interface RenameDialogProps {
  /** The current one. */
  name: string;
  /** The most characters the contract takes. */
  limit: number | undefined;
  /** What the new name means for others. */
  children: ReactNode;
  isPending: boolean;
  /** Shown at the field, until the name is edited. */
  error: unknown;
  onEdit: () => void;
  onRename: (name: string) => void;
  onClose: () => void;
  /** For one opened from a menu, which is gone by then. Called once the dialog is gone too. */
  onFocusBack?: (() => void) | undefined;
}

/** Open while it is rendered. */
export function RenameDialog(props: RenameDialogProps) {
  const { name: current, limit, children, isPending, error, onEdit, onRename, onClose, onFocusBack } = props;
  const [name, setName] = useState(current);
  const [empty, setEmpty] = useState(false);
  const problem = empty ? 'Enter a name.' : error !== null ? sentence(errorMessage(error)) : undefined;
  return (
    <Dialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <DialogContent
        {...(onFocusBack && {
          onCloseAutoFocus: (event: Event) => {
            event.preventDefault();
            onFocusBack();
          },
        })}
      >
        <DialogHeader>
          <DialogTitle>Rename {current}</DialogTitle>
          <DialogDescription>{children}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid grid-cols-1 gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            const chosen = name.trim();
            setEmpty(chosen === '');
            if (chosen !== '' && !isPending) onRename(chosen);
          }}
        >
          <Field label="Name" required error={problem}>
            <Input
              autoComplete="off"
              maxLength={limit}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setEmpty(false);
                onEdit();
              }}
            />
          </Field>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={isPending}>
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
