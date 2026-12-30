import type { PullRequest } from '@yoke/contracts';
import { Badge } from '@yoke/ui';
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react';

const STATES = {
  draft: { name: 'Draft', icon: GitPullRequestDraft, variant: 'secondary' },
  open: { name: 'Open', icon: GitPullRequest, variant: 'success' },
  merged: { name: 'Merged', icon: GitMerge, variant: 'info' },
  closed: { name: 'Closed', icon: GitPullRequestClosed, variant: 'outline' },
} as const;

export const CHECKS: Record<NonNullable<PullRequest['checks']>, string> = {
  pending: 'Checks are running',
  passing: 'Checks passed',
  failing: 'Checks failed',
};

/** The number and state of a pull request, short enough for a row of a list. */
export function PullRequestBadge({ pullRequest }: { pullRequest: PullRequest }) {
  const { number, state, draft, checks } = pullRequest;
  const { name, icon: Icon, variant } = STATES[state === 'open' && draft ? 'draft' : state];
  // Red says it before anybody opens the session.
  const isFailing = state === 'open' && checks === 'failing';
  return (
    <Badge variant={isFailing ? 'destructive' : variant}>
      <Icon aria-hidden />
      <span>
        #{number} {name}
      </span>
      {isFailing && <span className="sr-only">, {CHECKS.failing.toLowerCase()}</span>}
    </Badge>
  );
}
