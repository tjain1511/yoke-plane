import type { Dispatch, SetStateAction } from 'react';
import { useOutputs } from '../../api/workspace-queries.ts';
import { ChangesView } from './changes-view.tsx';
import { FilesView, type Opened } from './files-view.tsx';
import { HistoryView } from './history-view.tsx';
import { ArtifactView } from './artifact-view.tsx';
import { Failed, LoadingRows } from './parts.tsx';
import { WorkspaceContext, type WorkspaceContextValue } from './workspace-context.ts';

export interface WorkspaceViewsProps extends Omit<WorkspaceContextValue, 'outputs'> {
  /** Folders of the tree. Kept by who shows this, so that they stay open while another tab is there. */
  opened: Opened;
  onOpened: Dispatch<SetStateAction<Opened>>;
}

/** The files, changes, commits and outputs of a session, with all of their viewers. */
export default function WorkspaceViews({ opened, onOpened, ...context }: WorkspaceViewsProps) {
  const { org, session, place } = context;
  const outputs = useOutputs(org, session.id);
  if (!outputs.data) {
    return outputs.isError ? (
      <Failed title="The workspace could not be opened" query={outputs} />
    ) : (
      <LoadingRows label="Opening the workspace" />
    );
  }
  const { view } = place;
  return (
    <WorkspaceContext value={{ ...context, outputs: outputs.data }}>
      {view === 'files' && <FilesView opened={opened} onOpened={onOpened} />}
      {view === 'changes' && <ChangesView />}
      {view === 'history' && <HistoryView />}
      {view === 'outputs' && place.artifact && (
        <ArtifactView
          id={place.artifact}
          artifact={outputs.data.artifacts.find(({ id }) => id === place.artifact)}
        />
      )}
    </WorkspaceContext>
  );
}
