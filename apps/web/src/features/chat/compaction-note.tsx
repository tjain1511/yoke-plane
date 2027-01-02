import type { Compaction } from '@yoke/contracts';
import { CollapsibleCard } from '@yoke/ui';
import { FoldVertical } from 'lucide-react';
import { formatTokens } from '../usage/amounts.ts';
import { Markdown } from './markdown.tsx';

/** That the agent goes on with a summary of the conversation, and the summary when the harness gives it. */
export function CompactionNote({ compaction }: { compaction: Compaction }) {
  const { trigger, summary, tokensBefore, tokensAfter } = compaction;
  const sizes =
    tokensBefore !== null && tokensAfter !== null
      ? `${formatTokens(tokensBefore)} to ${formatTokens(tokensAfter)} tokens`
      : null;
  const details = [trigger === 'auto' ? 'automatic, the context was full' : 'on request', sizes];
  const line = (
    <>
      <FoldVertical aria-hidden className="mt-0.5 size-4 shrink-0 self-start" />
      <span className="min-w-0 wrap-anywhere">
        <span className="text-foreground">Conversation compacted</span>
        {`: ${details.filter((detail) => detail !== null).join(', ')}`}
      </span>
    </>
  );
  return (
    <div className="arrive grid min-w-0 gap-1.5 text-sm text-muted-foreground">
      {summary === null ? (
        <p className="flex items-center gap-2">{line}</p>
      ) : (
        <CollapsibleCard summary={line}>
          <div className="grid max-h-96 min-w-0 gap-3 overflow-y-auto leading-relaxed wrap-anywhere">
            <Markdown text={summary} />
          </div>
        </CollapsibleCard>
      )}
    </div>
  );
}
