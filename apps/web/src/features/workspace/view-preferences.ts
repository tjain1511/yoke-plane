import { useState } from 'react';
import { z } from 'zod';

const ViewPreferences = z.object({
  layout: z.enum(['unified', 'split']).catch('unified'),
  wrap: z.boolean().catch(false),
  /** Also what git ignores. */
  ignored: z.boolean().catch(false),
  /** Of the page beside the menu, in percent. */
  width: z.number().min(30).max(75).catch(55),
});
export type ViewPreferences = z.infer<typeof ViewPreferences>;
export const WIDTH = { smallest: 30, largest: 75, step: 5 };

const storageKey = (userId: string) => `yoke.workspace.v1:${userId}`;

function read(userId: string): ViewPreferences {
  let stored: unknown;
  try {
    stored = JSON.parse(localStorage.getItem(storageKey(userId)) ?? '{}');
  } catch {
    // Not readable, or storage is off.
  }
  return ViewPreferences.parse(typeof stored === 'object' && stored !== null ? stored : {});
}

/** How a person likes to read code. Kept in the browser. */
export function useViewPreferences(userId: string) {
  const [preferences, setPreferences] = useState(() => read(userId));
  const prefer = (change: Partial<ViewPreferences>) => {
    const next = { ...preferences, ...change };
    setPreferences(next);
    try {
      localStorage.setItem(storageKey(userId), JSON.stringify(next));
    } catch {
      // Storage is off or full: the choice still holds on this page.
    }
  };
  return [preferences, prefer] as const;
}
