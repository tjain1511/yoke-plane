import type { Activity } from '@yoke/contracts';
import { type ReactNode, useCallback } from 'react';
import { OpenBackgroundContext } from '../background/open-background.ts';
import { FileLinkContext, OpenWorkspaceContext } from './open-workspace.ts';
import { useFileLinks } from './use-file-links.ts';
import type { Go } from './use-place.ts';

interface WorkspaceLinksProps {
  org: string;
  sessionId: string;
  go: Go;
  children: ReactNode;
}

/** Everything in it can lead into the workspace of the session, and so can the links in its texts. */
export function WorkspaceLinks({ org, sessionId, go, children }: WorkspaceLinksProps) {
  const openFile = useFileLinks(org, sessionId, go);
  const openActivity = useCallback(
    ({ turnId, id }: Pick<Activity, 'turnId' | 'id'>) => {
      go({ view: 'overview', turn: turnId, activity: id });
    },
    [go],
  );
  return (
    <OpenWorkspaceContext value={go}>
      <FileLinkContext value={openFile}>
        <OpenBackgroundContext value={openActivity}>{children}</OpenBackgroundContext>
      </FileLinkContext>
    </OpenWorkspaceContext>
  );
}
