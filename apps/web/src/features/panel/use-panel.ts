import { useMediaQuery } from '@yoke/ui';
import { useMemo, useState } from 'react';
import { z } from 'zod';
import { usePlace } from '../workspace/use-place.ts';
import type { Place, View } from '../workspace/workspace-search.ts';
import { isForReading, tabOf } from './panel-tabs.ts';

/** From here on the panel is beside the conversation, and its tabs are always there. */
const BESIDE = '(min-width: 64rem)';
/** From here on there is room for the sidebar, the conversation and the panel, so it may open by itself. */
const ROOMY = '(min-width: 80rem)';

const Preference = z.object({
  open: z.boolean().catch(true),
  tab: z.enum(['overview', 'files', 'changes', 'outputs', 'access']).catch('overview'),
});
type Preference = z.infer<typeof Preference>;

// Kept in the browser like the choices for a new session: a habit and not a rule.
const storageKey = (userId: string) => `yoke.session-panel.v1:${userId}`;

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
 * the browser go through it. Without one it is the tab that the person had last, where there is room for it.
 */
export function usePanel(userId: string) {
  const { place: addressed, wide, go, setWide } = usePlace();
  const beside = useMediaQuery(BESIDE);
  const roomy = useMediaQuery(ROOMY);
  const [preference, setPreference] = useState(() => read(userId));
  // Not what was chosen since: the way back has to lead to where the page began.
  const [atFirst, setAtFirst] = useState<View | null>(preference.open ? preference.tab : null);
  const place = useMemo<Place | null>(
    () => addressed ?? (roomy && atFirst !== null ? { view: atFirst } : null),
    [addressed, roomy, atFirst],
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
    /** It has the whole page. Only what is there to be read can. */
    wide: wide && place !== null && isForReading(place),
    setWide,
    show: (view: View) => {
      save({ tab: tabOf(view), ...(roomy && { open: true }) });
      const inRepository = view === 'changes' || view === 'history';
      go({ view, ...(inRepository && { repository: place?.repository }) });
    },
    /** Opens where the person was last. */
    open: () => {
      go({ view: preference.tab });
    },
    close: () => {
      // On a small screen it is a sheet, which is closed after every look.
      if (roomy) save({ open: false });
      setAtFirst(null);
      if (addressed) go(null);
    },
  };
}
export type Panel = ReturnType<typeof usePanel>;
