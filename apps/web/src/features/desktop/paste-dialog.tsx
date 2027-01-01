import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Textarea,
} from '@yoke/ui';
import { useState } from 'react';

/** For browsers that do not give their clipboard to a page, and for who wants to see what is pasted. */
export function PasteDialog({
  container,
  onPaste,
  onClose,
}: {
  container: HTMLElement | undefined;
  onPaste: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md" container={container}>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            onPaste(text);
            onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>Paste text on the desktop</DialogTitle>
            <DialogDescription>It goes where the cursor is on the desktop.</DialogDescription>
          </DialogHeader>
          {/* It is often a password, so the dialog leaves no picture behind. */}
          <Textarea
            data-secret=""
            aria-label="Text to paste"
            rows={4}
            autoFocus
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={text === ''}>
              Paste
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
