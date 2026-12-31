import type { Session } from '@yoke/contracts';
import { useEffect } from 'react';
import { useRefreshPullRequest } from '../../api/git-queries.ts';
import type { RepositoryPlace } from '../../api/git.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { repositoriesOf } from './repositories.ts';

/** Asks the git host how the open pull requests stand, for as long as somebody looks at the session. */
export function FreshPullRequests({
  org,
  session,
  access,
  isBusy,
}: {
  org: string;
  session: Session;
  access: SessionAccess;
  isBusy: boolean;
}) {
  if (access !== 'write' || session.status !== 'open') return null;
  return repositoriesOf(session)
    .filter(({ status, pullRequest }) => status === 'ready' && pullRequest?.state === 'open')
    .map(({ id, fullName }) => (
      <Fresh
        key={id ?? fullName}
        org={org}
        place={{ sessionId: session.id, repositoryId: id }}
        isBusy={isBusy}
      />
    ));
}

function Fresh({ org, place, isBusy }: { org: string; place: RepositoryPlace; isBusy: boolean }) {
  const { mutate } = useRefreshPullRequest(org, place);
  // When the page opens and after each turn. The API asks the host at most every few seconds.
  useEffect(() => {
    if (!isBusy) mutate();
  }, [isBusy, mutate]);
  return null;
}
