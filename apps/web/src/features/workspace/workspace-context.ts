import type { Session, SessionOutputs } from '@yoke/contracts';
import { createContext, useContext } from 'react';
import type { SessionAccess } from '../../lib/access.ts';
import type { Go } from './use-place.ts';
import type { Place } from './workspace-search.ts';
import type { ViewPreferences } from './view-preferences.ts';

export interface WorkspaceContextValue {
  org: string;
  session: Session;
  access: SessionAccess;
  outputs: SessionOutputs;
  /** Whether a turn is queued, running or waiting for an approval. */
  isBusy: boolean;
  /** Changes with every event about the repositories. */
  repositorySeq: number;
  place: Place;
  go: Go;
  preferences: ViewPreferences;
  prefer: (change: Partial<ViewPreferences>) => void;
  /** Puts the path of a file into the message that is being written. Null for those who cannot write one. */
  mention: ((path: string) => void) | null;
  /** Null when there is no terminal to open. */
  openTerminal: ((directory: string) => void) | null;
}

export const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function useWorkspaceContext(): WorkspaceContextValue {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('useWorkspaceContext must be used inside WorkspaceViews');
  return value;
}
