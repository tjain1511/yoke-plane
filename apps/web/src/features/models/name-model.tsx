import { ModelId } from '@yoke/contracts';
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
import { useState } from 'react';

export interface NameModelDialogProps {
  open: boolean;
  /** The ID that is written there already. */
  initial: string;
  /** Null when nothing was named. */
  onDone: (id: string | null) => void;
  onCloseAutoFocus?: (event: Event) => void;
}

/** For a model that the harness does not list. */
export function NameModelDialog({ open, initial, onDone, onCloseAutoFocus }: NameModelDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={() => {
        onDone(null);
      }}
    >
      <DialogContent {...(onCloseAutoFocus && { onCloseAutoFocus })}>
        <NameModel initial={initial} onDone={onDone} />
      </DialogContent>
    </Dialog>
  );
}

function NameModel({ initial, onDone }: { initial: string; onDone: (id: string | null) => void }) {
  const [id, setId] = useState(initial);
  const [error, setError] = useState<string>();
  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        // The composer's form is around this one, as far as React is concerned.
        event.stopPropagation();
        const named = ModelId.safeParse(id.trim());
        if (named.success) onDone(named.data);
        else setError('Enter the ID of the model, for example claude-opus-5-6.');
      }}
    >
      <DialogHeader>
        <DialogTitle>Another model</DialogTitle>
        <DialogDescription>
          For a model that is not in the list. The harness decides whether it knows it and your account may
          use it; if not, the turn fails.
        </DialogDescription>
      </DialogHeader>
      <Field label="Model ID" required error={error}>
        <Input
          autoFocus
          autoComplete="off"
          spellCheck={false}
          value={id}
          onChange={(event) => {
            setId(event.target.value);
            setError(undefined);
          }}
        />
      </Field>
      <DialogFooter>
        <Button
          variant="outline"
          onClick={() => {
            onDone(null);
          }}
        >
          Cancel
        </Button>
        <Button type="submit">Use this model</Button>
      </DialogFooter>
    </form>
  );
}
