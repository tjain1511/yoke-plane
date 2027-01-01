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

const DISTANCES = ['Good', 'Fair', 'Slow'] as const;
/** How far away a machine feels. */
export type Distance = (typeof DISTANCES)[number];
/** From here on the pointer lags behind the hand. */
const NEAR_MS = 80;
const FAR_MS = 200;
/** It has to get this much better before it counts, so that one that varies does not switch to and fro. */
const MARGIN = 0.8;

const rank = (ms: number): number => (ms < NEAR_MS ? 0 : ms < FAR_MS ? 1 : 2);

/** Worse at once, and better only when it clearly is. */
export function rateDistance(before: Distance | null, ms: number): Distance {
  const clearly = Math.min(rank(ms / MARGIN), before === null ? 0 : DISTANCES.indexOf(before));
  return DISTANCES[Math.max(rank(ms), clearly)] ?? 'Slow';
}

/** What the VNC client asks of the server, each from 0 to 9. */
export interface PictureLevels {
  quality: number;
  compression: number;
}
/**
 * A full screen of text takes about 220, 170 or 140 KiB with the three automatic ones, and 530 KiB when sharp.
 * The server needs about the same time for each.
 */
export function pictureLevels(picture: DesktopPicture, distance: Distance | null): PictureLevels {
  if (picture === 'sharp') return { quality: 9, compression: 1 };
  if (picture === 'light' || distance === 'Slow') return { quality: 2, compression: 7 };
  return { quality: distance === 'Fair' ? 4 : 6, compression: 2 };
}
