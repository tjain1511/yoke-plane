import type { Session } from '@yoke/contracts';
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
  toast,
} from '@yoke/ui';
import { errorMessage } from '../../api/api-error.ts';
import { NotStopped, useClearConversation } from '../../api/queries.ts';

interface ClearDialogProps {
  org: string;
  session: Pick<Session, 'id' | 'title'>;
  /** The agent is at work, or a message waits. That has to end first. */
  busy: boolean;
  onClose: () => void;
  onFocusBack: () => void;
}

/** It stays until the server has answered, because there is no way back for the agent. */
export function ClearConversationDialog({ org, session, busy, onClose, onFocusBack }: ClearDialogProps) {
  const clear = useClearConversation(org);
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
          <AlertDialogTitle>Clear the conversation?</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            “{session.title}”: the agent forgets everything that was said and starts over with your next
            message. This cannot be undone. The machine, its files and all connections stay as they are. No
            message is deleted: you can still read them here, and they stay in the history.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {busy && !clear.isPending && (
          <p className="text-sm text-muted-foreground">
            The agent is at work. What it does now is stopped first, and so are its background tasks.
          </p>
        )}
        {clear.isError && (
          <Alert variant="destructive" title="The conversation was not cleared">
            {clear.error instanceof NotStopped ? clear.error.message : errorMessage(clear.error)}
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction
            loading={clear.isPending}
            onClick={(event) => {
              event.preventDefault();
              clear.mutate(
                { sessionId: session.id, stop: busy },
                {
                  onSuccess: ({ cleared }) => {
                    onClose();
                    toast({
                      ...(cleared && { variant: 'success' as const }),
                      title: cleared ? 'Conversation cleared' : 'There was nothing to clear',
                      description: session.title,
                    });
                  },
                },
              );
            }}
          >
            {busy ? 'Stop and clear' : 'Clear conversation'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
