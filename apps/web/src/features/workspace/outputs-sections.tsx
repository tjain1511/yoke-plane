import type { Artifact, Session } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Button, buttonVariants, cn, ErrorState, LoadingRows, RelativeTime } from '@yoke/ui';
import {
  Download,
  ExternalLink,
  File,
  FileImage,
  FileText,
  AppWindow,
  FileAudio,
  FileVideo,
  Table2,
} from 'lucide-react';
import { useState } from 'react';
import { useOutputs } from '../../api/workspace-queries.ts';
import { formatBytes } from '../../lib/format.ts';
import { useServices } from '../../services.tsx';
import { PullRequestLine } from '../git/repository-work.tsx';
import { repositoriesOf } from '../git/repositories.ts';
import { PanelSection } from '../panel/panel-section.tsx';
import { nameOf } from './paths.ts';
import { workspaceError } from './workspace-texts.ts';

const ICONS = {
  text: FileText,
  file: File,
  picture: FileImage,
  video: FileVideo,
  sound: FileAudio,
  table: Table2,
  page: AppWindow,
};

function iconOf({ mediaType, fileKind }: Artifact): keyof typeof ICONS {
  if (mediaType.startsWith('image/')) return 'picture';
  if (mediaType.startsWith('video/')) return 'video';
  if (mediaType.startsWith('audio/')) return 'sound';
  if (/^text\/(csv|tab-separated-values)/.test(mediaType)) return 'table';
  if (mediaType.startsWith('text/html')) return 'page';
  return fileKind === 'binary' ? 'file' : 'text';
}

/** From here on, the part of the room that is taken is worth a word. */
const NEARLY_FULL = 0.8;

/** So many are shown at first. */
const FEW = 5;

/** Of the session, wherever its machine is. Nothing while there are none. */
export function PullRequests({ session }: { session: Session }) {
  const pullRequests = repositoriesOf(session).flatMap(({ pullRequest }) => pullRequest ?? []);
  if (pullRequests.length === 0) return null;
  return (
    <PanelSection title="Pull requests" count={pullRequests.length}>
      <div className="grid gap-4">
        {pullRequests.map((pullRequest) => (
          <PullRequestLine key={pullRequest.url} pullRequest={pullRequest} />
        ))}
      </div>
    </PanelSection>
  );
}

interface ArtifactsProps {
  org: string;
  sessionId: string;
  /** Shows one of them in place of the list. */
  onOpen: (artifactId: string) => void;
}

/** The files that the session produced. The control plane has them, so they are there without the machine too. */
export function Artifacts({ org, sessionId, onOpen }: ArtifactsProps) {
  const outputs = useOutputs(org, sessionId);
  const [all, setAll] = useState(false);
  if (!outputs.data) {
    return (
      <PanelSection title="Artifacts">
        {outputs.isError ? (
          <ErrorState
            title="The artifacts could not be loaded"
            message={workspaceError(outputs.error)}
            retrying={outputs.isFetching}
            onRetry={() => void outputs.refetch()}
          />
        ) : (
          <LoadingRows label="Loading the artifacts" rows={2} />
        )}
      </PanelSection>
    );
  }
  const { artifacts, limits, usedBytes } = outputs.data;
  return (
    <PanelSection
      title="Artifacts"
      count={artifacts.length > 0 ? artifacts.length : undefined}
      action={
        usedBytes > NEARLY_FULL * limits.sessionBytes ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            {formatBytes(usedBytes)} of {formatBytes(limits.sessionBytes)}
          </span>
        ) : undefined
      }
    >
      {artifacts.length === 0 ? (
        <p className="text-muted-foreground">
          {limits.enabled
            ? 'Nothing yet. What the agent puts into its folder for outputs is kept here, also after the machine is gone.'
            : 'The settings of the organization do not keep files of a session.'}
        </p>
      ) : (
        <ul aria-label="Artifacts" className="-mx-2 grid grid-cols-1">
          {(all ? artifacts : artifacts.slice(0, FEW)).map((artifact) => (
            <ArtifactRow key={artifact.id} {...{ org, sessionId, artifact, onOpen }} />
          ))}
        </ul>
      )}
      {artifacts.length > FEW && (
        <Button
          size="sm"
          variant="ghost"
          className="-ml-2 justify-self-start px-2 text-muted-foreground hover:text-foreground"
          aria-expanded={all}
          onClick={() => {
            setAll(!all);
          }}
        >
          {all ? 'Show fewer' : `Show all ${String(artifacts.length)}`}
        </Button>
      )}
    </PanelSection>
  );
}

const actionClassName = cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'size-8');

function ArtifactRow({ org, sessionId, artifact, onOpen }: ArtifactsProps & { artifact: Artifact }) {
  const { workspaceUrls } = useServices();
  const { id, title, path, bytes, updatedAt } = artifact;
  const Icon = ICONS[iconOf(artifact)];
  return (
    <li className="group/row relative flex min-w-0 items-center rounded-md hover:bg-accent">
      <button
        type="button"
        className={cn(
          'flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1.5 text-left focus-visible:-outline-offset-2 pointer-coarse:pr-24',
          // Only what is below the buttons gives way to them.
          'group-focus-within/row:pr-18 group-hover/row:pr-18',
        )}
        onClick={() => {
          onOpen(id);
        }}
      >
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate text-sm" title={title}>
            {title}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {nameOf(path)} · {formatBytes(bytes)} · <RelativeTime value={updatedAt} />
          </span>
        </span>
      </button>
      <div className="absolute right-1 flex text-muted-foreground opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100">
        <Link
          to="/o/$orgSlug/sessions/$sessionId"
          params={{ orgSlug: org, sessionId }}
          search={{ view: 'outputs', artifact: id, wide: true }}
          target="_blank"
          rel="noopener"
          aria-label={`Open ${title} in a new tab`}
          title="Open in a new tab"
          className={actionClassName}
        >
          <ExternalLink aria-hidden />
        </Link>
        <a
          href={workspaceUrls.artifact(org, sessionId, artifact, { download: true })}
          download={nameOf(path)}
          aria-label={`Download ${title}`}
          title="Download"
          className={actionClassName}
        >
          <Download aria-hidden />
        </a>
      </div>
    </li>
  );
}
