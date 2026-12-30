import { useState } from 'react';

/** Cursor pages only know their next page, so the way back is remembered here. */
export function useCursorPages() {
  const [cursors, setCursors] = useState<string[]>([]);
  return {
    /** Undefined on the first page. */
    cursor: cursors.at(-1),
    pageNumber: cursors.length + 1,
    /** The handlers for Pagination; undefined where there is no such page. */
    controls: (nextCursor: string | null) => ({
      onPrevious:
        cursors.length > 0
          ? () => {
              setCursors(cursors.slice(0, -1));
            }
          : undefined,
      onNext:
        nextCursor !== null
          ? () => {
              setCursors([...cursors, nextCursor]);
            }
          : undefined,
    }),
  };
}
