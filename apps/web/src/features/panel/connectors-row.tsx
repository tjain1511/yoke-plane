import type { Session, SessionConnectorView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Alert, Avatar, LoadingRows } from '@yoke/ui';
import { Cable } from 'lucide-react';
import type { ReactNode } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useConnectors, usePutSessionConnectors, useSessionConnectors } from '../../api/queries.ts';
import { useMachineServers } from '../../api/machine-servers-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import {
  choiceOf,
  type ConnectorChoice,
  ConnectorChoices,
  CredentialLink,
} from '../connectors/connector-choices.tsx';
import { SCOPE_NAMES } from '../connectors/connectors.ts';
import { KeepSignIn } from '../machine-servers/keep-sign-in.tsx';
import { MachineServers } from '../machine-servers/machine-servers.tsx';
import { hasProblem } from '../machine-servers/texts.ts';
import { useOrg } from '../shell/org-context.ts';
import { ExpandableRow, namesOf, type RowState } from './panel-row.tsx';

interface ConnectorsRowProps extends RowState {
  org: string;
  session: Session;
  access: SessionAccess;
}

/** What the agent of this session can reach, and for its owner a way to change that. */
export function ConnectorsRow({ org, session, access, ...row }: ConnectorsRowProps) {
  const connectors = useSessionConnectors(org, session.id);
  const canChange = access === 'write' && session.status === 'open';
  const catalogue = useConnectors(org, { enabled: canChange && row.open });
  const canKeep = canChange && (catalogue.data?.offeredHarnesses.includes(session.harness) ?? false);
  const granted = connectors.data?.items;
  const onMachine = useMachineServers(org, session, row.open).data;
  const servers = onMachine?.servers ?? [];
  const used = servers.filter(({ state }) => !['offered', 'shadowed', 'refused'].includes(state));
  if (!canChange && !connectors.isError && !granted?.length && servers.length === 0) return null;
  const problem =
    !granted && connectors.isError
      ? 'They could not be loaded'
      : granted?.some(({ needsCredential, status }) => needsCredential || status === 'disabled') ||
          servers.some(hasProblem)
        ? 'Not all of them can be used'
        : null;
  return (
    <ExpandableRow
      {...row}
      icon={Cable}
      label="Connectors"
      summary={
        granted
          ? namesOf([...granted.map(({ displayName }) => displayName), ...used.map(({ name }) => name)])
          : connectors.isError
            ? 'Not loaded'
            : ''
      }
      count={(granted?.length ?? 0) + used.length}
      problem={problem}
    >
      {connectors.isError && !granted ? (
        <Alert variant="destructive" title="The connectors could not be loaded">
          {errorMessage(connectors.error)}
        </Alert>
      ) : !granted ? (
        <Loading />
      ) : canChange ? (
        <Change org={org} session={session} granted={granted} />
      ) : (
        <Granted granted={granted} />
      )}
      {onMachine && servers.length > 0 && (
        <MachineServers {...{ org, session, canChange }} view={onMachine} />
      )}
      {canKeep && <KeepSignIn org={org} session={session} />}
    </ExpandableRow>
  );
}

const Loading = () => <LoadingRows label="Loading the connectors" rows={2} />;

const Granted = ({ granted }: { granted: SessionConnectorView[] }) => (
  <>
    <List label="Connectors" granted={granted} />
    <p className="text-xs text-muted-foreground">Only the owner of an open session can change them.</p>
  </>
);

/** What cannot be changed here. */
const List = ({
  label,
  granted,
  children,
}: {
  label: string;
  granted: SessionConnectorView[];
  children?: (id: string) => ReactNode;
}) => (
  <ul aria-label={label} className="grid gap-3">
    {granted.map(({ id, name, displayName, scope, status, plugin, needsCredential, harnesses }) => (
      <li key={id} className="flex items-start gap-2">
        <Avatar decorative size="sm" name={displayName} />
        <div className="grid min-w-0 gap-0.5 pt-0.5">
          <span className="font-medium wrap-anywhere">{displayName}</span>
          <span className="text-xs text-muted-foreground wrap-anywhere">
            <span className="font-mono">{name}</span>, {SCOPE_NAMES[scope].toLowerCase()}
            {plugin && `, of the plugin ${plugin.name}`}
            {harnesses && ', connects from the harness'}
            {status === 'disabled'
              ? ', disabled'
              : needsCredential && (harnesses ? ', without a sign-in' : ', without a credential')}
          </span>
          {children?.(id)}
        </div>
      </li>
    ))}
  </ul>
);

function Change({
  org,
  session: { id: sessionId, harness },
  granted: all,
}: {
  org: string;
  session: Session;
  granted: SessionConnectorView[];
}) {
  const { slug } = useOrg();
  const catalogue = useConnectors(org);
  const put = usePutSessionConnectors(org, sessionId);
  if (catalogue.isPending) return <Loading />;
  const [granted, ofPlugins] = [
    all.filter(({ plugin }) => plugin === null),
    all.filter(({ plugin }) => plugin !== null),
  ];
  const connectors = catalogue.data?.items ?? [];
  const known = connectors.filter(({ plugin }) => plugin === null);
  const choices: ConnectorChoice[] = [
    ...known.map((connector) => choiceOf(connector, harness)),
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
      {choices.length === 0 && ofPlugins.length > 0 ? null : choices.length === 0 ? (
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
          // The choice counts at once. When the server refuses it, what was there comes back.
          selected={put.isPending ? put.variables : granted.map(({ id }) => id)}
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
      {ofPlugins.length > 0 && (
        <List label="Connectors of plugins" granted={ofPlugins}>
          {(id) => {
            const connector = connectors.find((one) => one.id === id);
            return connector && <CredentialLink choice={choiceOf(connector, harness)} />;
          }}
        </List>
      )}
      {choices.length > 0 && (
        <p className="text-xs text-muted-foreground">
          A change applies from the next tool call. The agent sees new tools from its next turn on.
        </p>
      )}
    </>
  );
}
