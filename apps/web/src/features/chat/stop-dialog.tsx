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

interface StopDialogProps {
  /** What runs next to the agent: "2 subagents and 1 background task". */
  running: string;
  /** The main agent has nothing to do any more, so there is only the rest to stop. */
  answered: boolean;
  onStop: () => void;
  onClose: () => void;
  onFocusBack: () => void;
}

/** Asked only where the harness cannot stop the agent without what runs next to it. */
export function StopDialog({ running, answered, onStop, onClose, onFocusBack }: StopDialogProps) {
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
          <AlertDialogTitle>{answered ? 'Stop what still runs?' : 'Stop the agent?'}</AlertDialogTitle>
          <AlertDialogDescription>
            {answered
              ? `The agent has answered. Still running: ${running}. What they have not finished is lost.`
              : `Next to it there is ${running}. That ends too: this harness cannot stop the agent alone.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep running</AlertDialogCancel>
          <AlertDialogAction onClick={onStop}>Stop everything</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
