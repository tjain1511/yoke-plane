import { IconButton, Input } from '@yoke/ui';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useState } from 'react';
import type { Matches } from './terminal-screen.tsx';

interface TerminalSearchProps {
  /** Null before anything was looked for. */
  matches: Matches | null;
  onSearch: (text: string, direction: 'typed' | 'next' | 'previous') => void;
  onClose: () => void;
}

/** Looks through everything that the terminal remembers, the newest first. */
export function TerminalSearch({ matches, onSearch, onClose }: TerminalSearchProps) {
  const [text, setText] = useState('');
  const found =
    text === '' || !matches
      ? ''
      : matches.count === 0
        ? 'Not found'
        : `${matches.shown > 0 ? String(matches.shown) : '?'} of ${String(matches.count)}`;
  return (
    <div
      role="search"
      aria-label="Terminal"
      className="flex shrink-0 items-center gap-1 border-b border-border px-gutter py-1 max-md:px-3"
    >
      <Input
        autoFocus
        aria-label="Search in the output"
        placeholder="Search in the output"
        className="h-7 max-w-72"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          onSearch(event.target.value, 'typed');
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
          else if (event.key === 'Enter') onSearch(text, event.shiftKey ? 'next' : 'previous');
          else return;
          event.preventDefault();
        }}
      />
      <span role="status" className="min-w-16 px-1 text-xs text-muted-foreground tabular-nums">
        {found}
      </span>
      <IconButton
        label="Previous match"
        className="size-7"
        onClick={() => {
          onSearch(text, 'previous');
        }}
      >
        <ChevronUp aria-hidden />
      </IconButton>
      <IconButton
        label="Next match"
        className="size-7"
        onClick={() => {
          onSearch(text, 'next');
        }}
      >
        <ChevronDown aria-hidden />
      </IconButton>
      <IconButton label="End the search" className="ml-auto size-7" onClick={onClose}>
        <X aria-hidden />
      </IconButton>
    </div>
  );
}
