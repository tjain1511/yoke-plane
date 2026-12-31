import { useEffect, useState } from 'react';

export type Outcome = 'success' | 'failure';

/** How long a button says how it went, in milliseconds. */
const SHOWN_MS = 2000;

/**
 * How the work of a button went, for its `outcome`: for a moment after it ended, and null otherwise. Takes a
 * mutation. For a button that stays: one whose dialog closes needs none.
 */
export function useOutcome({ status }: { status: 'idle' | 'pending' | 'success' | 'error' }): Outcome | null {
  const [seen, setSeen] = useState<{ status: string; outcome: Outcome | null }>({ status, outcome: null });
  if (seen.status !== status) {
    const ended = status === 'success' || status === 'error';
    setSeen({ status, outcome: ended ? (status === 'success' ? 'success' : 'failure') : null });
  }
  const { outcome } = seen;
  useEffect(() => {
    if (outcome === null) return;
    const timer = setTimeout(() => {
      setSeen((now) => ({ ...now, outcome: null }));
    }, SHOWN_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [outcome]);
  return outcome;
}
