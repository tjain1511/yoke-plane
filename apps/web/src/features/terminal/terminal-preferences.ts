import { useState } from 'react';
import { z } from 'zod';

export const FONT_SIZES = { smallest: 9, largest: 24 };

const Preferences = z.object({
  /** Shows keys before the machine echoes them. */
  prediction: z.enum(['auto', 'on', 'off']).catch('auto'),
  /** Null: as large as other code. */
  fontSize: z.number().int().min(FONT_SIZES.smallest).max(FONT_SIZES.largest).nullable().catch(null),
  copyOnSelect: z.boolean().catch(true),
  /** Gives a screen reader the text, which is otherwise only drawn. */
  screenReader: z.boolean().catch(false),
});
export type TerminalPreferences = z.infer<typeof Preferences>;

// Kept in the browser: a habit, and for the font a matter of this screen.
const storageKey = (userId: string) => `yoke.terminal.v1:${userId}`;

function read(userId: string): TerminalPreferences {
  try {
    return Preferences.parse(JSON.parse(localStorage.getItem(storageKey(userId)) ?? '{}'));
  } catch {
    // Not readable, or storage is off.
    return Preferences.parse({});
  }
}

export function useTerminalPreferences(userId: string) {
  const [preferences, setPreferences] = useState(() => read(userId));
  const change = (changes: Partial<TerminalPreferences>) => {
    const next = { ...preferences, ...changes };
    setPreferences(next);
    try {
      localStorage.setItem(storageKey(userId), JSON.stringify(next));
    } catch {
      // Storage is off or full: the choice still holds on this page.
    }
  };
  return [preferences, change] as const;
}
