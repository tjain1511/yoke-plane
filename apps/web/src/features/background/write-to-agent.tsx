import { type Activity, AGENT_MESSAGE_CHARS } from '@yoke/contracts';
import { Button, Textarea } from '@yoke/ui';
import { ArrowUp } from 'lucide-react';
import { type KeyboardEvent, type SubmitEvent, useId, useState } from 'react';
import { useAttempt } from '../chat/activity-controls.tsx';

interface WriteToAgentProps {
  activity: Activity;
  onWrite: (activity: Activity, text: string) => Promise<void>;
}

/** Takes over a subagent: what is written here goes to it, and its result still goes to the main agent. */
export function WriteToAgent({ activity, onWrite }: WriteToAgentProps) {
  const [text, setText] = useState('');
  const { pending, attempt } = useAttempt('The subagent did not get it');
  const hintId = useId();
  const send = () => {
    const body = text.trim();
    if (body === '' || pending) return;
    attempt(
      () => onWrite(activity, body),
      () => {
        setText('');
      },
    );
  };
  return (
    <form
      className="grid shrink-0 gap-2 border-t border-border px-4 py-3"
      onSubmit={(event: SubmitEvent) => {
        event.preventDefault();
        send();
      }}
    >
      <div className="flex items-end gap-2">
        <Textarea
          autoGrow
          rows={1}
          className="max-h-40"
          aria-label={`Write to ${activity.title}`}
          aria-describedby={hintId}
          placeholder="Write to this subagent"
          maxLength={AGENT_MESSAGE_CHARS}
          value={text}
          onChange={({ target }) => {
            setText(target.value);
          }}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            send();
          }}
        />
        <Button type="submit" disabled={text.trim() === ''} loading={pending}>
          {!pending && <ArrowUp aria-hidden />}
          Send
        </Button>
      </div>
      <p id={hintId} className="text-xs text-muted-foreground">
        {activity.takenOver
          ? 'You took over. Once it has nothing left to do, its result goes back to the main agent.'
          : 'Takes over this subagent. The main agent does not see what you write, and gets the result.'}
      </p>
    </form>
  );
}
