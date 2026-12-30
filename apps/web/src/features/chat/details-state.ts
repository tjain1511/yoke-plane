import { useMediaQuery } from '@yoke/ui';
import { useState } from 'react';
import { z } from 'zod';

/** From here on there is room for the sidebar, the conversation and the details beside each other. */
const WIDE = '(min-width: 80rem)';

const Preference = z.object({ shown: z.boolean() });

// Kept in the browser like the choices for a new session: a habit and not a rule.
const storageKey = (userId: string) => `yoke.session-details.v1:${userId}`;

function readShown(userId: string): boolean {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey(userId)) ?? 'null');
    return Preference.safeParse(stored).data?.shown ?? true;
  } catch {
    // Not readable, or storage is off.
    return true;
  }
}

function saveShown(userId: string, shown: boolean) {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify({ shown }));
  } catch {
    // Storage is off or full: the choice still holds on this page.
  }
}

export interface DetailsState {
  /** A column beside the conversation. Otherwise a sheet above it. */
  wide: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
}

/**
 * The column is remembered for the person. The sheet covers the conversation, so it always starts closed.
 * `taken`: something else has the room beside the conversation.
 */
export function useDetailsState(userId: string, { taken }: { taken: boolean }): DetailsState {
  const wide = useMediaQuery(WIDE) && !taken;
  const [column, setColumn] = useState(() => readShown(userId));
  const [sheet, setSheet] = useState(false);
  // Otherwise it would be back when the window gets narrow again.
  if (wide && sheet) setSheet(false);
  return {
    wide,
    open: wide ? column : sheet,
    setOpen: (open) => {
      if (!wide) {
        setSheet(open);
        return;
      }
      setColumn(open);
      saveShown(userId, open);
    },
  };
}
