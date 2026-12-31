import type { HookRun } from '@yoke/contracts';
import { Badge, CodeBlock, CollapsibleCard } from '@yoke/ui';
import { SquareSlash, Webhook } from 'lucide-react';

/** The message was a command, whose text the agent got instead. */
export const CommandNote = ({ command }: { command: string }) => (
  <p className="arrive flex items-start gap-2 text-sm text-muted-foreground">
    <SquareSlash aria-hidden className="mt-0.5 size-4 shrink-0" />
    <span className="min-w-0 wrap-anywhere">
      Used the command <span className="font-mono text-xs text-foreground">/{command}</span>
    </span>
  </p>
);

/** That a hook of a plugin ran, how it ended, and what it printed once somebody asks. */
export function HookNote({ run }: { run: HookRun }) {
  const { plugin, event, subject, ok, exitCode, output, note } = run;
  const line = (
    <>
      <Webhook aria-hidden className="mt-0.5 size-4 shrink-0 self-start" />
      <span className="min-w-0 wrap-anywhere">
        Hook of {plugin}: <span className="font-mono text-xs text-foreground">{event}</span>
        {subject !== undefined && ` for ${subject}`}
      </span>
      {!ok && (
        <Badge variant="warning" className="shrink-0">
          {exitCode === null ? 'Did not finish' : `Exit code ${String(exitCode)}`}
        </Badge>
      )}
    </>
  );
  return (
    <div className="arrive grid min-w-0 gap-1.5 text-sm text-muted-foreground">
      {output === '' ? (
        <p className="flex items-center gap-2">{line}</p>
      ) : (
        <CollapsibleCard summary={line}>
          <CodeBlock title="Output" code={output} className="max-h-96" />
        </CollapsibleCard>
      )}
      {note !== undefined && <p className="pl-6 text-xs wrap-anywhere">{note}</p>}
    </div>
  );
}
