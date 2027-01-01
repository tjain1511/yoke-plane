import type { ResourceRef } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { useSessionSecretBindings } from '../../api/secrets-queries.ts';
import { ConnectionAction } from '../secrets/connection-action.tsx';
import { useOrg } from '../shell/org-context.ts';
import { useChat } from './chat-context.ts';
import type { Notice } from './timeline.ts';

type Resource = Extract<Notice, { type: 'resource' }>['resource'];

const nameOf = ({ kind, name }: Resource): string =>
  kind === 'git_account' ? `the git account for ${name}` : `the ${kind} ${name}`;

/** One line before the answer, when something begins or ceases to be missing. */
export const resourceText = ({ resource, problem }: Extract<Notice, { type: 'resource' }>): string => {
  const name = nameOf(resource);
  return problem ? `Started without ${name}: ${problem.reason}.` : `${name.replace(/^t/, 'T')} works again.`;
};

const linkClassName = 'touch-target touch-target-text relative rounded-sm underline underline-offset-4';

/** What can be done about it, for whoever can. */
export function ResourceAction({ resource }: { resource: Resource }) {
  const { slug } = useOrg();
  const { access } = useChat();
  const params = { orgSlug: slug };
  const { id, kind } = resource;
  if (kind === 'connection') return <MissingConnection id={id} />;
  if (access !== 'write') return null;
  if (kind === 'git_account') {
    return (
      <Link to="/o/$orgSlug/settings/git" params={params} className={linkClassName}>
        Git accounts
      </Link>
    );
  }
  if (kind === 'connector') {
    return (
      <Link
        to="/o/$orgSlug/settings/connectors/$connectorId"
        params={{ ...params, connectorId: id }}
        className={linkClassName}
      >
        Open connector
      </Link>
    );
  }
  return kind === 'skill' ? (
    <Link
      to="/o/$orgSlug/settings/skills/$skillId"
      params={{ ...params, skillId: id }}
      className={linkClassName}
    >
      Open skill
    </Link>
  ) : (
    <Link
      to="/o/$orgSlug/settings/plugins/$pluginId"
      params={{ ...params, pluginId: id }}
      className={linkClassName}
    >
      Open plugin
    </Link>
  );
}

/** Only while it does not work: an older line is history. */
function MissingConnection({ id }: Pick<ResourceRef, 'id'>) {
  const { slug } = useOrg();
  const { session, access } = useChat();
  const bindings = useSessionSecretBindings(slug, session.id).data;
  const source = bindings?.items.find((binding) => binding.source.id === id)?.source;
  return source ? <ConnectionAction source={source} access={access} /> : null;
}

/** The same for one that stopped a turn. Only its name is in the error. */
export function NeededConnectionAction({ name }: { name: string }) {
  const { slug } = useOrg();
  const { session, access } = useChat();
  const bindings = useSessionSecretBindings(slug, session.id).data;
  const source = bindings?.items.find((binding) => binding.source.name === name)?.source;
  return source ? <ConnectionAction source={source} access={access} /> : null;
}
