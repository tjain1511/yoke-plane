import { useMediaQuery } from '@yoke/ui';
import { useMemo, useState } from 'react';
import { z } from 'zod';
import { usePlace } from '../workspace/use-place.ts';
import type { Place, View } from '../workspace/workspace-search.ts';
import { tabOf } from './panel-tabs.ts';

/** From here on the panel is beside the conversation, below it is a sheet. */
const BESIDE = '(min-width: 64rem)';

const Preference = z.object({
  open: z.boolean().catch(false),
  tab: z.enum(['overview', 'files', 'changes', 'outputs', 'access']).catch('overview'),
});
type Preference = z.infer<typeof Preference>;

// Kept in the browser like the choices for a new session: a habit and not a rule.
const storageKey = (userId: string) => `yoke.session-panel.v2:${userId}`;

function read(userId: string): Preference {
  let stored: unknown;
  try {
    stored = JSON.parse(localStorage.getItem(storageKey(userId)) ?? '{}');
  } catch {
    // Not readable, or storage is off.
  }
  return Preference.parse(typeof stored === 'object' && stored !== null ? stored : {});
}

/**
 * What the panel of a session shows. The address decides, so that a link leads to the same and the buttons of
 * the browser go through it. Without one it is closed, unless the person left it open beside a conversation.
 */
export function usePanel(userId: string) {
  const { place: addressed, wide, go, setWide } = usePlace();
  const beside = useMediaQuery(BESIDE);
  const [preference, setPreference] = useState(() => read(userId));
  // Not what was chosen since: the way back has to lead to where the page began.
  const [atFirst, setAtFirst] = useState<View | null>(preference.open ? preference.tab : null);
  const place = useMemo<Place | null>(
    () => addressed ?? (beside && atFirst !== null ? { view: atFirst } : null),
    [addressed, beside, atFirst],
  );
  const save = (change: Partial<Preference>) => {
    const next = { ...preference, ...change };
    setPreference(next);
    try {
      localStorage.setItem(storageKey(userId), JSON.stringify(next));
    } catch {
      // Storage is off or full: the choice still holds on this page.
    }
  };
  return {
    beside,
    place,
    go,
    /** It has the whole page, whichever of its tabs is shown. */
    wide: wide && place !== null,
    setWide,
    show: (view: View) => {
      save({ tab: tabOf(view), ...(beside && { open: true }) });
      const inRepository = view === 'changes' || view === 'history';
      go({ view, ...(inRepository && { repository: place?.repository }) });
    },
    /** Opens where the person was last. */
    open: () => {
      if (beside) save({ open: true });
      go({ view: preference.tab });
    },
    close: () => {
      // On a small screen it is a sheet, which is closed after every look.
      if (beside) save({ open: false });
      setAtFirst(null);
      if (addressed) go(null);
    },
  };
}
export type Panel = ReturnType<typeof usePanel>;
