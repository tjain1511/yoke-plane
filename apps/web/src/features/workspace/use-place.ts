import { useNavigate, useSearch } from '@tanstack/react-router';
import { useCallback, useMemo } from 'react';
import type { Place } from './workspace-search.ts';

const SESSION = '/o/$orgSlug/sessions/$sessionId';

/** What the workspace shows is in the address, so the buttons of the browser go through it. */
export function usePlace() {
  const { view, wide = false, ...rest } = useSearch({ from: SESSION });
  const navigate = useNavigate({ from: SESSION });
  const go = useCallback(
    (place: Place | null, { replace = false }: { replace?: boolean } = {}) =>
      void navigate({
        search: (before) => (place ? { ...place, ...(before.wide && { wide: true }) } : {}),
        replace,
      }),
    [navigate],
  );
  const setWide = useCallback(
    (wide: boolean) =>
      void navigate({
        search: ({ wide: _, ...before }) => ({ ...before, ...(wide && { wide }) }),
        replace: true,
      }),
    [navigate],
  );
  const { repository, path, folder, line, commit, range, branch, artifact, turn, activity } = rest;
  const place = useMemo<Place | null>(
    () =>
      view ? { view, repository, path, folder, line, commit, range, branch, artifact, turn, activity } : null,
    [view, repository, path, folder, line, commit, range, branch, artifact, turn, activity],
  );
  return { place, wide, go, setWide };
}
export type Go = ReturnType<typeof usePlace>['go'];
