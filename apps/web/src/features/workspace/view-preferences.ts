import { useState } from 'react';
import { z } from 'zod';

const ViewPreferences = z.object({
  layout: z.enum(['unified', 'split']).catch('unified'),
  wrap: z.boolean().catch(false),
  /** Also what git ignores. */
  ignored: z.boolean().catch(false),
  /**
   * Of the panel in rem, the same for all of its tabs. All of their names fit at first. It had another name
   * and 32 rem before, which was kept with every other choice, so the old one does not say what anybody chose.
   */
  panelRem: z.number().min(24).max(64).catch(36),
});
export type ViewPreferences = z.infer<typeof ViewPreferences>;
export const PANEL_WIDTH = { smallest: 24, largest: 64 } as const;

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
