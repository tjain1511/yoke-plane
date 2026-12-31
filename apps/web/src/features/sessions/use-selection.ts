import { useState } from 'react';

/** Which rows of a list are chosen. What leaves the list is no longer chosen. */
export function useSelection<T extends { id: string }>(items: readonly T[]) {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  /** Where a range starts: the last one that was chosen alone. */
  const [anchor, setAnchor] = useState<string | null>(null);
  const selected = items.filter(({ id }) => ids.has(id));
  return {
    selected,
    has: (id: string) => ids.has(id),
    /** With `toHere`, everything between the last one and this one becomes the same as this one. */
    toggle: (id: string, toHere: boolean) => {
      const at = items.findIndex((item) => item.id === id);
      const from = toHere ? items.findIndex((item) => item.id === anchor) : -1;
      const range =
        from < 0 ? [id] : items.slice(Math.min(at, from), Math.max(at, from) + 1).map(({ id }) => id);
      const next = new Set(selected.map(({ id }) => id));
      for (const one of range) {
        if (ids.has(id)) next.delete(one);
        else next.add(one);
      }
      setIds(next);
      setAnchor(id);
    },
    select: (chosen: readonly T[]) => {
      setIds(new Set(chosen.map(({ id }) => id)));
      setAnchor(null);
    },
  };
}
