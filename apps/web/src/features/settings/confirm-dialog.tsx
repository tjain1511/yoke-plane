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
} from '@yoke/ui';
import type { ReactNode } from 'react';
import { errorMessage } from '../../api/api-error.ts';

export interface ConfirmDialogProps {
  title: string;
  /** What will happen, and to whom. */
  children: ReactNode;
  action: string;
  /** A choice that belongs to it, below the words. */
  extra?: ReactNode;
  destructive?: boolean;
  isPending: boolean;
  /** Shown in the dialog, which stays open. */
  error: unknown;
  onConfirm: () => void;
  onClose: () => void;
}

/** Open while it is rendered. */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const { title, children, action, extra, destructive = false, isPending, error, onConfirm, onClose } = props;
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{children}</AlertDialogDescription>
        </AlertDialogHeader>
        {extra}
        {error !== null && (
          <Alert variant="destructive" title="That did not work">
            {errorMessage(error)}
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant={destructive ? 'destructive' : 'default'}
            loading={isPending}
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
