import { useState } from 'react';
import { z } from 'zod';

/** `match`: the desktop takes the size of the panel. `fit`: its picture does. `actual`: neither. */
export const DesktopSize = z.enum(['match', 'fit', 'actual']);
export type DesktopSize = z.infer<typeof DesktopSize>;
/** `auto` follows how far away the machine is. */
export const DesktopPicture = z.enum(['auto', 'sharp', 'light']);
export type DesktopPicture = z.infer<typeof DesktopPicture>;

const DesktopPreferences = z.object({
  size: DesktopSize.catch('match'),
  picture: DesktopPicture.catch('auto'),
  /** Keys go to the machine while it has the focus. In full screen also those of the browser. */
  keys: z.boolean().catch(true),
});
export type DesktopPreferences = z.infer<typeof DesktopPreferences>;

const STORAGE_KEY = 'yoke.desktop.v1';

function read(): DesktopPreferences {
  let stored: unknown;
  try {
    stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
  } catch {
    // Not readable, or storage is off.
  }
  return DesktopPreferences.parse(typeof stored === 'object' && stored !== null ? stored : {});
}

/** How a person likes to see desktops. Kept in the browser, because it is about this screen. */
export function useDesktopPreferences() {
  const [preferences, setPreferences] = useState(read);
  const prefer = (change: Partial<DesktopPreferences>) => {
    const next = { ...preferences, ...change };
    setPreferences(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage is off or full: the choice still holds on this page.
    }
  };
  return [preferences, prefer] as const;
}

/** From here on the pointer lags behind the hand. */
const NEAR_MS = 80;
export const FAR_MS = 200;
export const distance = (ms: number): 'Good' | 'Fair' | 'Slow' =>
  ms < NEAR_MS ? 'Good' : ms < FAR_MS ? 'Fair' : 'Slow';

/** What the VNC client asks of the server, each from 0 to 9. */
export interface PictureLevels {
  quality: number;
  compression: number;
}
export function pictureLevels(picture: DesktopPicture, isFar: boolean): PictureLevels {
  if (picture === 'sharp') return { quality: 9, compression: 1 };
  if (picture === 'light' || isFar) return { quality: 2, compression: 7 };
  return { quality: 6, compression: 2 };
}
