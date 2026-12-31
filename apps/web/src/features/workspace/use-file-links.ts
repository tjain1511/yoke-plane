import { toast } from '@yoke/ui';
import { useQueryClient } from '@tanstack/react-query';
import type { SessionOutputs } from '@yoke/contracts';
import { useCallback, useEffect, useRef } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { fileQuery, outputsQuery, workspaceQuery } from '../../api/workspace-queries.ts';
import { sentence } from '../../lib/format.ts';
import { useServices } from '../../services.tsx';
import { type FileLink, isInOutputs, keptAt, placesOf } from './file-links.ts';
import type { OpenFileLink } from './open-workspace.ts';
import type { Go } from './use-place.ts';
import type { Place } from './workspace-search.ts';
import { problemOf } from './workspace-texts.ts';

type Refusal = 'outside' | 'gone';
const REFUSALS: Record<Refusal, string> = {
  outside: 'This file is not in the session’s workspace',
  gone: 'This file no longer exists',
};

/**
 * Opens the files that messages link to: a kept one among the outputs, which needs no machine, and any other
 * in the files. What does not exist or is somewhere else is said, and the page stays as it is.
 */
export function useFileLinks(org: string, sessionId: string, go: Go): OpenFileLink {
  const { api } = useServices();
  const queryClient = useQueryClient();
  /** Only the last one that was chosen opens, and none after the session was left. */
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current++;
    },
    [],
  );

  const find = useCallback(
    async (link: FileLink, from: string | null): Promise<Place | Refusal> => {
      const outputs = await queryClient.query(outputsQuery(api, org, sessionId));
      const { artifacts, files } = outputs;
      const kept = (path: string) => artifacts.find((one) => one.path === path);
      const overview: SessionOutputs['overview'] =
        outputs.overview ??
        (files.available
          ? await queryClient.query(workspaceQuery(api, org, sessionId, { kind: 'overview' }))
          : null);
      const line = link.line ?? undefined;
      const moved = keptAt(link, artifacts);
      if (!overview && link.path.startsWith('/')) {
        // Nobody knows where the workspace was. The view says why there are no files.
        return moved ? { view: 'outputs', artifact: moved.id, line } : { view: 'files' };
      }
      const places = placesOf(link, overview ?? { directory: '/', repositories: [] }, from);
      const [likeliest] = places;
      if (likeliest === undefined) {
        return moved ? { view: 'outputs', artifact: moved.id, line } : 'outside';
      }
      let refusal: Refusal = 'gone';
      for (const path of places) {
        const artifact = kept(path);
        // The copy of another file can be older than the file.
        if (artifact && (isInOutputs(path) || !files.available)) {
          return { view: 'outputs', artifact: artifact.id, line };
        }
        if (!files.available) continue;
        if (path === '') return { view: 'files' };
        try {
          // The view shows what was read here.
          await queryClient.infiniteQuery(
            fileQuery(api, org, sessionId, { path, commit: null }, files.viewBytes),
          );
          return { view: 'files', path, line };
        } catch (error) {
          const problem = problemOf(error);
          if (problem === 'wrong_kind') return { view: 'files', folder: path };
          if (problem === 'not_allowed') refusal = 'outside';
          // The view says what went wrong, and can try again.
          else if (problem !== 'not_found') return { view: 'files', path, line };
        }
      }
      return files.available ? refusal : { view: 'files', path: likeliest, line };
    },
    [api, queryClient, org, sessionId],
  );

  return useCallback(
    async (link, from) => {
      const own = ++latest.current;
      const found = await find(link, from).catch((error: unknown) => {
        if (own === latest.current) {
          toast({
            variant: 'destructive',
            title: 'The file could not be opened',
            description: sentence(errorMessage(error)),
          });
        }
        return null;
      });
      if (found === null || own !== latest.current) return;
      if (typeof found === 'string') {
        toast({ variant: 'warning', title: REFUSALS[found], description: link.path });
      } else go(found);
    },
    [find, go],
  );
}
