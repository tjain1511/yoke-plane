import {
  Alert,
  Button,
  CodeBlock,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@yoke/ui';
import type { ReactNode } from 'react';

export interface OneTimeSecretProps {
  title: string;
  description: ReactNode;
  /** What to copy, with the secret among it. */
  values: { label: string; value: string }[];
  /** What to do when it is lost, as a sentence. */
  whenLost: string;
  onClose: () => void;
}

/**
 * Shows a secret that the API gives out once. Open while it is rendered: the page holds the secret in
 * its state only, and drops it in `onClose`, so that nothing of it is left behind.
 */
export function OneTimeSecret({ title, description, values, whenLost, onClose }: OneTimeSecretProps) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        // It is gone at once, without a picture of it that fades.
        data-secret
        // A click beside it must not lose what cannot be shown again.
        onInteractOutside={(event) => {
          event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Alert variant="warning" title="Copy it now. It is not shown again.">
          Keep it like a password. {whenLost}
        </Alert>
        {values.map(({ label, value }) => (
          <CodeBlock key={label} title={label} code={value} wrap />
        ))}
        <DialogFooter>
          <Button onClick={onClose}>I have copied it</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
