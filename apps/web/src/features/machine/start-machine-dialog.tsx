import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@yoke/ui';

interface StartMachineDialogProps {
  onStart: () => void;
  onClose: () => void;
  /** Called once it is gone, if the focus does not go back by itself. */
  onFocusBack?: () => void;
}

/** Nobody gets an empty machine in place of their files without having been told. */
export function StartMachineDialog({ onStart, onClose, onFocusBack }: StartMachineDialogProps) {
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          if (!onFocusBack) return;
          event.preventDefault();
          onFocusBack();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Start a new machine?</AlertDialogTitle>
          <AlertDialogDescription>
            The previous machine of this session is gone, and its files with it. The new one starts empty.
            Repositories are cloned again with your next message. The conversation is kept.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Not now</AlertDialogCancel>
          <AlertDialogAction variant="default" onClick={onStart}>
            Start machine
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
