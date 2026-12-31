import type { Artifact, WorkspaceRepository } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, buttonVariants, cn, RelativeTime } from '@yoke/ui';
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
  GitBranch,
} from 'lucide-react';
import { formatBytes } from '../../lib/format.ts';
import { useServices } from '../../services.tsx';
import { PullRequestLine } from '../git/repository-work.tsx';
import { counted, repositoriesOf } from '../git/repositories.ts';
import { PanelSection } from '../panel/panel-section.tsx';
import { ArtifactView } from './artifact-view.tsx';
import { nameOf } from './paths.ts';
import { useWorkspaceContext } from './workspace-context.ts';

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

/** What came out of the session. The control plane has all of it, so it is there without the machine too. */
export function OutputsView() {
  const { session, outputs, place } = useWorkspaceContext();
  const { artifacts, overview, overviewAt, limits, usedBytes, files } = outputs;
  if (place.artifact !== undefined) {
    return <ArtifactView id={place.artifact} artifact={artifacts.find(({ id }) => id === place.artifact)} />;
  }
  const pullRequests = repositoriesOf(session).flatMap(({ pullRequest }) => pullRequest ?? []);
  const repositories = overview?.repositories ?? [];
  const branches = repositories.filter((one) => one.branches.length > 0);
  // While the machine can answer, they are among the changes.
  const unpushed = files.available ? [] : repositories.filter((one) => one.unpushed.length > 0);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {pullRequests.length > 0 && (
        <PanelSection title="Pull requests" count={pullRequests.length}>
          <div className="grid gap-4">
            {pullRequests.map((pullRequest) => (
              <PullRequestLine key={pullRequest.url} pullRequest={pullRequest} />
            ))}
          </div>
        </PanelSection>
      )}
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
          <p className="text-sm text-muted-foreground">
            {limits.enabled
              ? 'Nothing yet. What the agent puts into its folder for outputs is kept here, also after the machine is gone.'
              : 'The settings of the organization do not keep files of a session.'}
          </p>
        ) : (
          <ul aria-label="Artifacts" className="-mx-2 grid grid-cols-1">
            {artifacts.map((artifact) => (
              <ArtifactRow key={artifact.id} artifact={artifact} />
            ))}
          </ul>
        )}
      </PanelSection>
      {branches.map((repository) => (
        <PanelSection
          key={repository.path}
          title={titled('Branches', repository, repositories)}
          count={repository.branches.length}
        >
          <Branches repository={repository} linked={files.available} />
        </PanelSection>
      ))}
      {unpushed.map((repository) => (
        <PanelSection
          key={repository.path}
          title={titled('Commits not pushed', repository, repositories)}
          count={repository.unpushed.length}
        >
          <ul className="grid gap-2 text-sm">
            {repository.unpushed.map(({ commit, subject, at }) => (
              <li key={commit} className="flex min-w-0 items-baseline gap-2">
                <code className="shrink-0 font-mono text-xs text-muted-foreground">{commit.slice(0, 8)}</code>
                <span className="min-w-0 flex-1 truncate">{subject}</span>
                <RelativeTime value={at} className="shrink-0 text-xs text-muted-foreground" />
              </li>
            ))}
          </ul>
        </PanelSection>
      ))}
      {!files.available && overview && overviewAt !== null && (
        <p className="border-t border-border p-4 text-xs text-muted-foreground">
          Branches and commits as of <RelativeTime value={overviewAt} />.
        </p>
      )}
    </div>
  );
}

const titled = (title: string, { name }: WorkspaceRepository, all: readonly WorkspaceRepository[]) =>
  all.length > 1 ? `${title} of ${name}` : title;

const actionClassName = cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'size-8');

function ArtifactRow({ artifact }: { artifact: Artifact }) {
  const { org, session, go } = useWorkspaceContext();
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
          go({ view: 'outputs', artifact: id });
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
          params={{ orgSlug: org, sessionId: session.id }}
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
          href={workspaceUrls.artifact(org, session.id, artifact, { download: true })}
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

function Branches({ repository, linked }: { repository: WorkspaceRepository; linked: boolean }) {
  const { go } = useWorkspaceContext();
  const { base } = repository;
  return (
    <ul aria-label="Branches" className="grid grid-cols-1 gap-3 text-sm">
      {repository.branches.map(({ name, published, ahead, behind, unpushed, subject }) => {
        const facts = [
          // The base itself is only ahead of what the host has, which is what was not pushed.
          name !== base &&
            ahead !== null &&
            ahead > 0 &&
            `${counted(ahead, 'commit')} ahead of ${base ?? 'the base'}`,
          behind !== null && behind > 0 && `${String(behind)} behind`,
          unpushed > 0 && `${String(unpushed)} not pushed`,
        ].filter((fact) => fact !== false);
        return (
          <li key={name} className="grid gap-1">
            <span className="flex min-w-0 items-center gap-2">
              <GitBranch aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              {linked ? (
                <button
                  type="button"
                  className="touch-target relative min-w-0 truncate rounded-sm text-left underline-offset-4 hover:underline"
                  onClick={() => {
                    const branch = name === repository.branch ? {} : { branch: name };
                    go({ view: 'history', repository: repository.path, ...branch });
                  }}
                >
                  {name}
                </button>
              ) : (
                <span className="min-w-0 truncate">{name}</span>
              )}
              <Badge variant={published ? 'secondary' : 'outline'}>
                {!published ? 'Only here' : unpushed > 0 ? 'Partly pushed' : 'Pushed'}
              </Badge>
            </span>
            <span className="truncate pl-6 text-xs text-muted-foreground">
              {facts.length > 0 ? facts.join(', ') : subject}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
