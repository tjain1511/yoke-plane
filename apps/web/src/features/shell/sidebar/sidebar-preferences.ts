import { useState } from 'react';
import { z } from 'zod';

const SidebarPreferences = z.object({
  collapsed: z.boolean().catch(false),
  grouping: z.enum(['day', 'project']).catch('day'),
});
export type SidebarPreferences = z.infer<typeof SidebarPreferences>;

// Kept in the browser like the choices for a new session: a habit and not a rule.
const storageKey = (userId: string) => `yoke.sidebar.v1:${userId}`;

function read(userId: string): SidebarPreferences {
  let stored: unknown = null;
  try {
    stored = JSON.parse(localStorage.getItem(storageKey(userId)) ?? 'null');
  } catch {
    // Not readable, or storage is off.
  }
  return SidebarPreferences.parse(stored ?? {});
}

/** How the person likes the sidebar, in every organization. */
export function useSidebarPreferences(userId: string) {
  const [preferences, setPreferences] = useState(() => read(userId));
  const change = (next: Partial<SidebarPreferences>) => {
    const changed = { ...preferences, ...next };
    setPreferences(changed);
    try {
      localStorage.setItem(storageKey(userId), JSON.stringify(changed));
    } catch {
      // Storage is off or full: the choice still holds on this page.
    }
  };
  return [preferences, change] as const;
}
