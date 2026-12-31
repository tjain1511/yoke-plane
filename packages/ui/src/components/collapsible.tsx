import { ChevronRight } from 'lucide-react';
import { Collapsible as RadixCollapsible } from 'radix-ui';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn.ts';

export interface CollapsibleCardProps {
  /** Always visible. It names the button, so keep it to text, badges and icons. */
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
}

/** A bordered row that opens to show more, for example a tool call. */
export function CollapsibleCard({ summary, children, defaultOpen = false, className }: CollapsibleCardProps) {
  return (
    <RadixCollapsible.Root
      defaultOpen={defaultOpen}
      className={cn(
        'min-w-0 overflow-hidden rounded-lg border border-border bg-card text-sm shadow-xs',
        className,
      )}
    >
      <RadixCollapsible.Trigger className="group flex min-h-10 w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-muted/50 active:bg-muted focus-visible:-outline-offset-2 pointer-coarse:min-h-11">
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90"
        />
        <span className="flex min-w-0 flex-1 items-center gap-2">{summary}</span>
      </RadixCollapsible.Trigger>
      <RadixCollapsible.Content className="overflow-hidden data-[state=closed]:animate-collapse data-[state=open]:animate-expand">
        <div className="border-t border-border p-3">{children}</div>
      </RadixCollapsible.Content>
    </RadixCollapsible.Root>
  );
}
