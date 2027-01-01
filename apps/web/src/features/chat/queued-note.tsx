import { Button, StatusGlyph } from '@yoke/ui';
import { Undo2, Zap } from 'lucide-react';
import { useAttempt } from './activity-controls.tsx';
import { useChat } from './chat-context.ts';
import { focusComposer } from './focus.ts';
import type { UserItem } from './timeline.ts';

/** Below a message that waits for the turn that runs: when the agent gets it, and what can be done about that. */
export function QueuedNote({ item }: { item: UserItem }) {
  const { waitOf } = useChat();
  const sending = useAttempt('It still waits for the agent');
  const removing = useAttempt('It was not taken back');
  const wait = waitOf(item);
  if (!wait) return null;
  const { note, sendNow, takeBack } = wait;
  return (
    <div className="arrive flex max-w-[85%] flex-wrap items-center justify-end gap-x-1 gap-y-1.5 text-xs text-muted-foreground">
      <span role="status" className="mr-1 inline-flex items-center gap-1.5">
        <StatusGlyph state="queued" />
        {note}
      </span>
      {sendNow && (
        <Button
          size="sm"
          variant="ghost"
          loading={sending.pending}
          onClick={() => {
            sending.attempt(sendNow, focusComposer);
          }}
        >
          {!sending.pending && <Zap aria-hidden />}
          Send now
        </Button>
      )}
      {takeBack && (
        <Button
          size="sm"
          variant="ghost"
          loading={removing.pending}
          onClick={() => {
            removing.attempt(takeBack, focusComposer);
          }}
        >
          {!removing.pending && <Undo2 aria-hidden />}
          Take back
        </Button>
      )}
    </div>
  );
}
