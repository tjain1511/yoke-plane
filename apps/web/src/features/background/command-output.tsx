import { type Activity, MAX_OUTPUT_BYTES } from '@yoke/contracts';
import { Button, CopyButton, IconButton, toast } from '@yoke/ui';
import { Download, Pause, Play } from 'lucide-react';
import { useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useActivityOutput } from '../../api/background-queries.ts';
import { formatBytes } from '../../lib/format.ts';
import { useServices } from '../../services.tsx';
import { isRunning } from '../chat/activities.ts';
import { useFollow } from './use-follow.ts';

interface CommandOutputProps {
  org: string;
  sessionId: string;
  activity: Activity;
  /** The last lines that the conversation has. All there is once the turn is over. */
  tail: string | null;
  /** The machine still knows the whole of it. */
  live: boolean;
}

/** What a command writes, as in a terminal. */
export function CommandOutput({ org, sessionId, activity, tail, live }: CommandOutputProps) {
  const { api } = useServices();
  const [paused, setPaused] = useState(false);
  const [saving, setSaving] = useState(false);
  const output = useActivityOutput(org, sessionId, activity, { enabled: live, follow: !paused });
  const text = output.data?.text ?? tail ?? '';
  const { ref, onScroll, ...view } = useFollow(text, true);
  const running = isRunning(activity);
  const following = running && !paused && view.following;
  const isCut = output.data !== undefined && output.data.bytes > new Blob([output.data.text]).size;

  const download = () => {
    setSaving(true);
    const whole = live
      ? api.activityOutput(org, sessionId, activity, { bytes: MAX_OUTPUT_BYTES }).then((full) => full.text)
      : Promise.resolve(text);
    whole
      .then((content) => {
        const address = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
        const link = document.createElement('a');
        link.href = address;
        link.download = 'output.txt';
        link.click();
        URL.revokeObjectURL(address);
      })
      .catch((error: unknown) => {
        toast({
          ...{ variant: 'destructive', title: 'The output was not downloaded' },
          description: errorMessage(error),
        });
      })
      .finally(() => {
        setSaving(false);
      });
  };

  return (
    <section
      aria-label="Output"
      className="flex min-h-48 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-muted/60"
    >
      <div className="flex min-h-9 shrink-0 items-center gap-1 border-b border-border pr-1 pl-3 pointer-coarse:min-h-11">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {output.data ? `Output, ${formatBytes(output.data.bytes)}` : 'Output'}
        </span>
        {running && live && (
          <Button
            size="sm"
            variant="ghost"
            className="px-2"
            onClick={() => {
              setPaused(following);
              view.setFollowing(!following);
            }}
          >
            {following ? <Pause aria-hidden /> : <Play aria-hidden />}
            {following ? 'Pause' : 'Follow'}
          </Button>
        )}
        <CopyButton value={text} label="Copy the output" />
        <IconButton
          label="Download the output"
          className="size-7 [&_svg]:size-3.5"
          disabled={text === ''}
          loading={saving}
          onClick={download}
        >
          <Download aria-hidden />
        </IconButton>
      </div>
      <div
        ref={ref}
        role="group"
        aria-label="What it wrote"
        tabIndex={0}
        className="min-h-0 flex-1 overflow-auto overscroll-contain p-3 font-mono text-xs leading-relaxed focus-visible:-outline-offset-2"
        onScroll={onScroll}
      >
        {isCut && <p className="pb-2 font-sans text-muted-foreground">Only the end is shown here.</p>}
        {!live && text !== '' && (
          <p className="pb-2 font-sans text-muted-foreground">
            These are the last lines. The whole output was on the machine until the turn ended.
          </p>
        )}
        {text === '' ? (
          <p className="font-sans text-muted-foreground">
            {running ? 'No output yet.' : 'There is no output.'}
          </p>
        ) : (
          <pre className="wrap-anywhere whitespace-pre-wrap">{text}</pre>
        )}
      </div>
    </section>
  );
}
