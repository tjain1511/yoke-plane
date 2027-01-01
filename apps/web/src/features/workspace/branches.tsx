import type { WorkspaceRepository } from '@yoke/contracts';
import { Badge, RelativeTime } from '@yoke/ui';
import { GitBranch } from 'lucide-react';
import { counted } from '../git/repositories.ts';
import { PanelSection } from '../panel/panel-section.tsx';
import { Unavailable } from './parts.tsx';
import { useWorkspaceContext } from './workspace-context.ts';

type Branch = WorkspaceRepository['branches'][number];

const factsOf = ({ name, ahead, behind, unpushed }: Branch, base: string | null) =>
  [
    // The base itself is only ahead of what the host has, which is what was not pushed.
    name !== base &&
      ahead !== null &&
      ahead > 0 &&
      `${counted(ahead, 'commit')} ahead of ${base ?? 'the base'}`,
    behind !== null && behind > 0 && `${String(behind)} behind`,
    unpushed > 0 && `${String(unpushed)} not pushed`,
  ]
    .filter((fact) => fact !== false)
    .join(', ');

const PushedBadge = ({ branch: { published, unpushed } }: { branch: Branch }) => (
  <Badge variant={published ? 'secondary' : 'outline'}>
    {!published ? 'Only here' : unpushed > 0 ? 'Partly pushed' : 'Pushed'}
  </Badge>
);

/** Where the branch stands whose commits are below. Nothing of one that only the host has. */
export function BranchState({ repository, name }: { repository: WorkspaceRepository; name: string | null }) {
  const branch = repository.branches.find((one) => one.name === name);
  if (!branch) return null;
  return (
    <p className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-2 text-xs text-muted-foreground">
      <PushedBadge branch={branch} />
      <span className="min-w-0 truncate">{factsOf(branch, repository.base)}</span>
    </p>
  );
}

const titled = (title: string, { name }: WorkspaceRepository, all: readonly WorkspaceRepository[]) =>
  all.length > 1 ? `${title} of ${name}` : title;

/** The branches and what was not pushed, as the platform has them from the last turn, without the machine. */
export function RememberedCommits() {
  const { overview, overviewAt } = useWorkspaceContext().outputs;
  const repositories = overview?.repositories ?? [];
  if (repositories.length === 0) return <Unavailable />;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <Unavailable />
      {repositories
        .filter(({ unpushed }) => unpushed.length > 0)
        .map((repository) => (
          <PanelSection
            key={repository.path}
            title={titled('Commits not pushed', repository, repositories)}
            count={repository.unpushed.length}
          >
            <ul aria-label="Commits not pushed" className="grid gap-2 text-sm">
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
          </PanelSection>
        ))}
      {repositories
        .filter(({ branches }) => branches.length > 0)
        .map((repository) => (
          <PanelSection
            key={repository.path}
            title={titled('Branches', repository, repositories)}
            count={repository.branches.length}
          >
            <ul aria-label="Branches" className="grid grid-cols-1 gap-3 text-sm">
              {repository.branches.map((branch) => (
                <li key={branch.name} className="grid gap-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <GitBranch aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 truncate">{branch.name}</span>
                    <PushedBadge branch={branch} />
                  </span>
                  <span className="truncate pl-6 text-xs text-muted-foreground">
                    {factsOf(branch, repository.base) || branch.subject}
                  </span>
                </li>
              ))}
            </ul>
          </PanelSection>
        ))}
      {overviewAt !== null && (
        <p className="border-t border-border p-4 text-xs text-muted-foreground">
          Branches and commits as of <RelativeTime value={overviewAt} />.
        </p>
      )}
    </div>
  );
}
