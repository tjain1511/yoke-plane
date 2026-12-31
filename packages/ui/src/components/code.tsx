import { Check, ChevronRight, Copy, type LucideIcon, TriangleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { cn } from '../lib/cn.ts';
import { IconButton } from './button.tsx';

export interface CopyButtonProps {
  value: string;
  /** Says what is copied, for example "Copy session ID". */
  label?: string;
  /** Also shows for a moment above the button, in words, how it went. */
  says?: boolean;
  /** Where two of them are side by side, one needs another picture. */
  icon?: LucideIcon;
  className?: string;
}

type CopyState = 'idle' | 'copied' | 'failed';
const COPY_ICONS = { copied: Check, failed: TriangleAlert };
const COPY_MESSAGES: Record<CopyState, string> = { idle: '', copied: 'Copied', failed: 'Copying failed' };
const RESET_MS = 2000;

async function copy(value: string): Promise<CopyState> {
  try {
    // Rejects without permission, and is missing on pages not served over HTTPS or localhost.
    await navigator.clipboard.writeText(value);
    return 'copied';
  } catch {
    return 'failed';
  }
}

export function CopyButton({ value, label = 'Copy', says = false, icon = Copy, className }: CopyButtonProps) {
  const [state, setState] = useState<CopyState>('idle');
  const [answered, setAnswered] = useState(false);
  const Icon = state === 'idle' ? icon : COPY_ICONS[state];

  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => {
      setState('idle');
    }, RESET_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [state]);

  return (
    <span className="relative inline-flex">
      <IconButton
        label={label}
        className={cn('size-7 [&_svg]:size-3.5', className)}
        onClick={() => {
          setAnswered(true);
          void copy(value).then(setState);
        }}
      >
        <Icon
          // A new element for each state, so that one takes the place of the other.
          key={state}
          aria-hidden
          className={cn(
            answered && 'animate-mark-in',
            state === 'copied' && 'text-success',
            state === 'failed' && 'text-destructive',
          )}
        />
      </IconButton>
      <span
        role="status"
        className={cn(
          says && state !== 'idle'
            ? 'pointer-events-none absolute bottom-full left-1/2 z-(--z-sticky) mb-1 -translate-x-1/2 animate-pop-in rounded-md bg-primary px-2 py-1 text-xs whitespace-nowrap text-primary-foreground shadow-md'
            : 'sr-only',
        )}
      >
        {COPY_MESSAGES[state]}
      </span>
    </span>
  );
}

function CodeFrame({
  title,
  copyValue,
  children,
}: {
  title: string;
  copyValue: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-border bg-muted/60">
      <div className="flex h-9 items-center justify-between border-b border-border pr-1 pl-3 pointer-coarse:h-11 pointer-coarse:pr-0">
        <span className="truncate text-xs text-muted-foreground">{title}</span>
        <CopyButton value={copyValue} label={`Copy ${title}`} />
      </div>
      {children}
    </div>
  );
}

export interface CodeBlockProps {
  code: string;
  /** Shown above the code, for example a file name or "Output". */
  title?: string;
  /** Wraps long lines instead of scrolling sideways. */
  wrap?: boolean;
  /** Limits the code area, for example `max-h-64`. */
  className?: string;
}

export function CodeBlock({ code, title = 'Code', wrap = false, className }: CodeBlockProps) {
  return (
    <CodeFrame title={title} copyValue={code}>
      <pre
        // Not a region: a conversation can hold many blocks with the same title, and landmarks must differ.
        role="group"
        aria-label={title}
        tabIndex={0}
        className={cn(
          'overflow-auto p-3 font-mono text-xs leading-relaxed focus-visible:-outline-offset-2',
          wrap && 'wrap-anywhere whitespace-pre-wrap',
          className,
        )}
      >
        <code>{code}</code>
      </pre>
    </CodeFrame>
  );
}

export interface JsonViewProps {
  /** Any JSON value, for example tool arguments. */
  value: unknown;
  title?: string;
  /** Levels that start open. */
  openDepth?: number;
  className?: string;
}

const MAX_ENTRIES = 100;

export function JsonView({ value, title = 'JSON', openDepth = 1, className }: JsonViewProps) {
  return (
    <CodeFrame title={title} copyValue={JSON.stringify(value, null, 2)}>
      <div className={cn('overflow-auto p-3 font-mono text-xs leading-relaxed', className)}>
        <JsonNode name={null} value={value} depth={0} openDepth={openDepth} />
      </div>
    </CodeFrame>
  );
}

interface JsonNodeProps {
  name: string | null;
  value: unknown;
  depth: number;
  openDepth: number;
}

function JsonNode({ name, value, depth, openDepth }: JsonNodeProps) {
  const [open, setOpen] = useState(depth < openDepth);
  const nameText = name === null ? null : <span className="text-muted-foreground">{name}: </span>;

  if (typeof value !== 'object' || value === null) {
    return (
      <div className="pl-5 wrap-anywhere whitespace-pre-wrap">
        {nameText}
        <span className={typeof value === 'string' ? 'text-success' : 'text-info'}>
          {JSON.stringify(value)}
        </span>
      </div>
    );
  }

  const isArray = Array.isArray(value);
  const entries: [string, unknown][] = Object.entries(value);
  const summary = isArray ? `[${String(entries.length)}]` : `{${String(entries.length)}}`;
  if (entries.length === 0) {
    return (
      <div className="pl-5">
        {nameText}
        {isArray ? '[]' : '{}'}
      </div>
    );
  }
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        className="flex items-center gap-1 rounded-sm text-left hover:bg-accent pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        onClick={() => {
          setOpen(!open);
        }}
      >
        <ChevronRight
          aria-hidden
          className={cn('size-4 shrink-0 transition-transform', open && 'rotate-90')}
        />
        <span>
          {nameText}
          <span className="text-muted-foreground">{summary}</span>
        </span>
      </button>
      {/* Closed branches are not rendered, which keeps large payloads cheap. */}
      {open && (
        <div className="ml-2 border-l border-border pl-2">
          {entries.slice(0, MAX_ENTRIES).map(([key, child]) => (
            <JsonNode key={key} name={key} value={child} depth={depth + 1} openDepth={openDepth} />
          ))}
          {entries.length > MAX_ENTRIES && (
            <div className="pl-5 text-muted-foreground">
              {entries.length - MAX_ENTRIES} more; copy to see everything
            </div>
          )}
        </div>
      )}
    </div>
  );
}
