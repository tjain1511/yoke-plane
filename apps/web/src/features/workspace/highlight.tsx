import { useQuery } from '@tanstack/react-query';
import { memo, useMemo } from 'react';
import type { Token } from './highlighter.ts';
import { languageOf } from './languages.ts';

/** More than this makes the page slow, and is read by nobody for its colours. */
const MOST = 400_000;

/** The colours of the statuses and of the terminal, which are easy to read in both themes. */
const COLOURS: Record<string, string> = {
  ...{ comment: 'text-muted-foreground italic', quote: 'text-muted-foreground italic' },
  ...{
    keyword: 'text-terminal-magenta',
    'selector-tag': 'text-terminal-magenta',
    name: 'text-terminal-magenta',
  },
  ...{
    doctag: 'text-terminal-magenta',
    section: 'font-semibold',
    strong: 'font-semibold',
    emphasis: 'italic',
  },
  ...{
    string: 'text-success',
    regexp: 'text-success',
    addition: 'text-success',
    link: 'text-info underline',
  },
  ...{ number: 'text-warning', literal: 'text-warning', symbol: 'text-warning', bullet: 'text-warning' },
  ...{ title: 'text-info', attr: 'text-info', attribute: 'text-info', property: 'text-info' },
  ...{ type: 'text-terminal-cyan', built_in: 'text-terminal-cyan', 'selector-class': 'text-terminal-cyan' },
  ...{ meta: 'text-muted-foreground', deletion: 'text-destructive', variable: 'text-terminal-cyan' },
};

/** The lines of a text in colours. Null until they are known, and for a language that is not. */
export function useHighlighted(text: string, path: string): Token[][] | null {
  const language = languageOf(path);
  const highlighter = useQuery({
    queryKey: ['highlighter'],
    queryFn: () => import('./highlighter.ts'),
    enabled: language !== null && text !== '' && text.length <= MOST,
    staleTime: Infinity,
    gcTime: Infinity,
  }).data;
  return useMemo(
    () =>
      highlighter && language !== null && text.length <= MOST && highlighter.knows(language)
        ? highlighter.highlightLines(text, language)
        : null,
    [highlighter, language, text],
  );
}

export const Coloured = memo(function Coloured({ tokens }: { tokens: readonly Token[] }) {
  return tokens.map(({ text, kind }, index) =>
    kind !== null && COLOURS[kind] !== undefined ? (
      <span key={index} className={COLOURS[kind]}>
        {text}
      </span>
    ) : (
      text
    ),
  );
});
