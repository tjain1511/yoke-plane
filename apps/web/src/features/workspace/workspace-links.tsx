import type { ReactNode } from 'react';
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
  return (
    <OpenWorkspaceContext value={go}>
      <FileLinkContext value={openFile}>{children}</FileLinkContext>
    </OpenWorkspaceContext>
  );
}
