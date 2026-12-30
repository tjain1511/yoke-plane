import type { Artifact, SentImage, WorkspaceRepository } from '@yoke/contracts';
import { Badge, buttonVariants, cn, RelativeTime } from '@yoke/ui';
import { Download, ExternalLink, File, FileImage, FileText, GitBranch, type LucideIcon } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { formatBytes } from '../../lib/format.ts';
import { useServices } from '../../services.tsx';
import { PullRequestLine } from '../git/changes-section.tsx';
import { counted, repositoriesOf } from '../git/repositories.ts';
import { useMachine } from '../connect/machine-context.ts';
import { ArtifactView } from './artifact-view.tsx';
import { CommitRow } from './history-view.tsx';
import { nameOf } from './paths.ts';
import { useWorkspaceContext } from './workspace-context.ts';

const ICONS: Record<Artifact['fileKind'], LucideIcon> = {
  text: FileText,
  markdown: FileText,
  pdf: FileText,
  image: FileImage,
  binary: File,
};

/** What came out of the session. The control plane has all of it, so it is there without the machine too. */
export function OutputsView() {
  const { session, outputs, place } = useWorkspaceContext();
  const { artifacts, images, overview, overviewAt, limits, usedBytes, files } = outputs;
  const ports = useMachine()?.ports;
  const pages = ports?.pages ?? [];
  if (place.artifact !== undefined) {
    return <ArtifactView id={place.artifact} artifact={artifacts.find(({ id }) => id === place.artifact)} />;
  }
  const pullRequests = repositoriesOf(session).flatMap(({ pullRequest }) => pullRequest ?? []);
  const repositories = overview?.repositories ?? [];
  const branches = repositories.filter((one) => one.branches.length > 0);
  const unpushed = repositories.filter((one) => one.unpushed.length > 0);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {pullRequests.length > 0 && (
        <Group title="Pull requests">
          <div className="grid gap-2">
            {pullRequests.map((pullRequest) => (
              <PullRequestLine key={pullRequest.url} pullRequest={pullRequest} />
            ))}
          </div>
        </Group>
      )}
      <Group
        title="Artifacts"
        note={
          artifacts.length > 0
            ? `${formatBytes(usedBytes)} of ${formatBytes(limits.sessionBytes)}`
            : undefined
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
      </Group>
      {branches.map((repository) => (
        <Group key={repository.path} title={titled('Branches', repository, repositories)}>
          <Branches repository={repository} linked={files.available} />
        </Group>
      ))}
      {unpushed.map((repository) => (
        <Group key={repository.path} title={titled('Commits not pushed', repository, repositories)}>
          {files.available ? (
            <ul className="-mx-3 divide-y divide-border">
              {repository.unpushed.map((commit) => (
                <li key={commit.commit}>
                  <CommitRow repository={repository.path} commit={commit} />
                </li>
              ))}
            </ul>
          ) : (
            <ul className="grid gap-2 text-sm">
              {repository.unpushed.map(({ commit, subject, at }) => (
                <li key={commit} className="flex min-w-0 items-baseline gap-2">
                  <code className="shrink-0 font-mono text-xs text-muted-foreground">
                    {commit.slice(0, 8)}
                  </code>
                  <span className="min-w-0 flex-1 truncate">{subject}</span>
                  <RelativeTime value={at} className="shrink-0 text-xs text-muted-foreground" />
                </li>
              ))}
            </ul>
          )}
        </Group>
      ))}
      {pages.length > 0 && (
        <Group title="Open ports">
          <ul className="grid gap-2 text-sm">
            {pages.map(({ id, port, label }) => (
              <li key={id}>
                <button
                  type="button"
                  className="touch-target relative inline-flex items-center gap-2 rounded-sm underline-offset-4 hover:underline"
                  onClick={() => {
                    if (port !== null) ports?.visit(port);
                  }}
                >
                  <ExternalLink aria-hidden className="size-4 text-muted-foreground" />
                  {label ?? 'Port'} {port}
                </button>
              </li>
            ))}
          </ul>
        </Group>
      )}
      {images.length > 0 && (
        <Group title="Images of the conversation">
          <Images images={images} />
        </Group>
      )}
      {overview && overviewAt !== null && (
        <p className="border-t border-border p-4 text-xs text-muted-foreground">
          Branches and commits as of <RelativeTime value={overviewAt} />.
        </p>
      )}
    </div>
  );
}

const titled = (title: string, { name }: WorkspaceRepository, all: readonly WorkspaceRepository[]) =>
  all.length > 1 ? `${title} of ${name}` : title;

function Group({ title, note, children }: { title: string; note?: string | undefined; children: ReactNode }) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="grid grid-cols-1 gap-3 border-t border-border p-4 first:border-t-0"
    >
      <div className="flex items-baseline justify-between gap-4 text-xs text-muted-foreground">
        <h3 id={headingId} className="font-medium">
          {title}
        </h3>
        {note !== undefined && <span className="tabular-nums">{note}</span>}
      </div>
      {children}
    </section>
  );
}

function ArtifactRow({ artifact }: { artifact: Artifact }) {
  const { org, session, go } = useWorkspaceContext();
  const { workspaceUrls } = useServices();
  const { id, title, path, fileKind, bytes, updatedAt } = artifact;
  const Icon = ICONS[fileKind];
  return (
    <li className="flex min-w-0 items-center gap-1">
      <button
        type="button"
        className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-accent"
        onClick={() => {
          go({ view: 'outputs', artifact: id });
        }}
      >
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate text-sm">{title}</span>
          <span className="truncate text-xs text-muted-foreground">
            {nameOf(path)} · {formatBytes(bytes)} · <RelativeTime value={updatedAt} />
          </span>
        </span>
      </button>
      <a
        href={workspaceUrls.artifact(org, session.id, artifact, { download: true })}
        download={nameOf(path)}
        aria-label={`Download ${title}`}
        title="Download"
        className={cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'size-8')}
      >
        <Download aria-hidden />
      </a>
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

function Images({ images }: { images: readonly SentImage[] }) {
  const { org, session } = useWorkspaceContext();
  const { imageUrl } = useServices();
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(calc(var(--space-unit)*28),1fr))] gap-3">
      {images.map(({ id, name }) => (
        <li key={id}>
          <a
            href={imageUrl(org, session.id, id)}
            target="_blank"
            rel="noreferrer noopener"
            title={name}
            className="block overflow-hidden rounded-md border border-border"
          >
            <img
              src={imageUrl(org, session.id, id)}
              alt={name}
              loading="lazy"
              className="aspect-square w-full bg-muted object-cover"
            />
          </a>
        </li>
      ))}
    </ul>
  );
}
