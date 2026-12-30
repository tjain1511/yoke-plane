import type { Session, SessionConnectorView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Alert, Avatar, Skeleton } from '@yoke/ui';
import { errorMessage } from '../../api/api-error.ts';
import { useConnectors, usePutSessionConnectors, useSessionConnectors } from '../../api/queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { choiceOf, type ConnectorChoice, ConnectorChoices } from '../connectors/connector-choices.tsx';
import { SCOPE_NAMES } from '../connectors/connectors.ts';
import { useOrg } from '../shell/org-context.ts';
import { DetailsSection } from './details-section.tsx';

interface ConnectorsSectionProps {
  org: string;
  session: Session;
  access: SessionAccess;
}

/** What the agent of this session can reach, and for its owner a way to change that. */
export function ConnectorsSection({ org, session, access }: ConnectorsSectionProps) {
  const connectors = useSessionConnectors(org, session.id);
  const canChange = access === 'write' && session.status === 'open';
  const granted = connectors.data?.items;
  // Nothing to see and nothing to do.
  if (!canChange && !connectors.isError && !granted?.length) return null;
  return (
    <DetailsSection title="Connectors">
      {connectors.isError && !granted ? (
        <Alert variant="destructive" title="The connectors could not be loaded">
          {errorMessage(connectors.error)}
        </Alert>
      ) : !granted ? (
        <Loading />
      ) : canChange ? (
        <Change org={org} sessionId={session.id} granted={granted} />
      ) : (
        <Granted granted={granted} />
      )}
    </DetailsSection>
  );
}

const Loading = () => (
  <div role="status" className="grid gap-2">
    <span className="sr-only">Loading the connectors</span>
    <Skeleton className="w-2/3" />
    <Skeleton className="w-1/2" />
  </div>
);

function Granted({ granted }: { granted: SessionConnectorView[] }) {
  return (
    <>
      <ul aria-label="Connectors" className="grid gap-3">
        {granted.map(({ id, name, displayName, scope, status, needsCredential }) => (
          <li key={id} className="flex items-start gap-2">
            <Avatar decorative size="sm" name={displayName} />
            <div className="grid min-w-0 gap-0.5 pt-0.5">
              <span className="font-medium wrap-anywhere">{displayName}</span>
              <span className="text-xs text-muted-foreground wrap-anywhere">
                <span className="font-mono">{name}</span>, {SCOPE_NAMES[scope].toLowerCase()}
                {status === 'disabled' ? ', disabled' : needsCredential && ', without a credential'}
              </span>
            </div>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">Only the owner of an open session can change them.</p>
    </>
  );
}

function Change({
  org,
  sessionId,
  granted,
}: {
  org: string;
  sessionId: string;
  granted: SessionConnectorView[];
}) {
  const { slug } = useOrg();
  const catalogue = useConnectors(org);
  const put = usePutSessionConnectors(org, sessionId);
  if (catalogue.isPending) return <Loading />;
  const known = catalogue.data?.items ?? [];
  const choices: ConnectorChoice[] = [
    ...known.map(choiceOf),
    // The catalogue may not have loaded. What the session has can be taken away all the same.
    ...granted
      .filter(({ id }) => !known.some((connector) => connector.id === id))
      .map((connector) => ({ ...connector, problem: null, canAddCredential: false })),
  ];
  return (
    <>
      {catalogue.isError && !catalogue.data && (
        <Alert variant="destructive" title="Other connectors could not be loaded">
          {errorMessage(catalogue.error)}
        </Alert>
      )}
      {choices.length === 0 ? (
        <p>
          There are no connectors yet.{' '}
          <Link
            to="/o/$orgSlug/settings/connectors"
            params={{ orgSlug: slug }}
            className="rounded-sm underline underline-offset-4"
          >
            Open connectors
          </Link>
        </p>
      ) : (
        <ConnectorChoices
          label="Connectors"
          layout="rows"
          choices={choices}
          selected={granted.map(({ id }) => id)}
          busy={put.isPending}
          onChange={(selected) => {
            put.mutate(selected);
          }}
        />
      )}
      {put.isError && (
        <Alert variant="destructive" title="The connectors were not changed">
          {errorMessage(put.error)}
        </Alert>
      )}
      {choices.length > 0 && (
        <p className="text-xs text-muted-foreground">
          A change applies from the next tool call. The agent sees new tools from its next turn on.
        </p>
      )}
    </>
  );
}
