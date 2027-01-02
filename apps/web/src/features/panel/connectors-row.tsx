import type { Session, SessionConnectorView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Alert, Avatar, LoadingRows } from '@yoke/ui';
import { Cable } from 'lucide-react';
import { errorMessage } from '../../api/api-error.ts';
import { useConnectors, usePutSessionConnectors, useSessionConnectors } from '../../api/queries.ts';
import { useMachineServers } from '../../api/machine-servers-queries.ts';
import { useSessionPlugins } from '../../api/plugins-queries.ts';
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
import { RequiredInSession, serversOfPlugins } from '../plugins/required-servers.tsx';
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
  const plugins = useSessionPlugins(org, session.id);
  const ofPlugins = serversOfPlugins(granted ?? [], plugins.data?.items ?? [], (id) => {
    const connector = catalogue.data?.items.find((one) => one.id === id);
    return canChange && connector && <CredentialLink choice={choiceOf(connector, session.harness)} />;
  });
  /** Those without a connector. */
  const programs = ofPlugins.filter(({ key }) => !granted?.some(({ id }) => id === key));
  const onMachine = useMachineServers(org, session, row.open).data;
  const servers = onMachine?.servers ?? [];
  const used = servers.filter(({ state }) => !['offered', 'shadowed', 'refused'].includes(state));
  if (!canChange && !connectors.isError && !granted?.length && servers.length + ofPlugins.length === 0) {
    return null;
  }
  const problem =
    !granted && connectors.isError
      ? 'They could not be loaded'
      : granted?.some(({ needsCredential, status }) => needsCredential || status === 'disabled') ||
          servers.some(hasProblem) ||
          ofPlugins.some(({ usable }) => !usable)
        ? 'Not all of them can be used'
        : null;
  return (
    <ExpandableRow
      {...row}
      icon={Cable}
      label="Connectors"
      summary={
        granted
          ? namesOf([
              ...granted.map(({ displayName }) => displayName),
              ...programs.map(({ title }) => title),
              ...used.map(({ name }) => name),
            ])
          : connectors.isError
            ? 'Not loaded'
            : ''
      }
      count={(granted?.length ?? 0) + programs.length + used.length}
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
      <RequiredInSession
        {...{ org, canChange }}
        sessionId={session.id}
        granted={plugins.data?.items}
        servers={ofPlugins}
      />
      {onMachine && servers.length > 0 && (
        <MachineServers {...{ org, session, canChange }} view={onMachine} />
      )}
      {canKeep && <KeepSignIn org={org} session={session} />}
    </ExpandableRow>
  );
}

const Loading = () => <LoadingRows label="Loading the connectors" rows={2} />;

/** No plugin of the session needs it. */
const isFree = ({ requiredBy }: SessionConnectorView) => requiredBy.length === 0;

const Granted = ({ granted }: { granted: SessionConnectorView[] }) => (
  <>
    <List granted={granted.filter(isFree)} />
    <p className="text-xs text-muted-foreground">Only the owner of an open session can change them.</p>
  </>
);

/** What cannot be changed here. */
const List = ({ granted }: { granted: SessionConnectorView[] }) => (
  <ul aria-label="Connectors" className="grid gap-3">
    {granted.map(({ id, name, displayName, scope, status, needsCredential, harnesses }) => (
      <li key={id} className="flex items-start gap-2">
        <Avatar decorative size="sm" name={displayName} />
        <div className="grid min-w-0 gap-0.5 pt-0.5">
          <span className="font-medium wrap-anywhere">{displayName}</span>
          <span className="text-xs text-muted-foreground wrap-anywhere">
            <span className="font-mono">{name}</span>, {SCOPE_NAMES[scope].toLowerCase()}
            {harnesses && ', connects from the harness'}
            {status === 'disabled'
              ? ', disabled'
              : needsCredential && (harnesses ? ', without a sign-in' : ', without a credential')}
          </span>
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
  const granted = all.filter(isFree);
  // They go along with every change: the api refuses one that leaves them out.
  const required = all.filter((one) => !isFree(one)).map(({ id }) => id);
  const connectors = catalogue.data?.items ?? [];
  const known = connectors.filter(({ id, plugin }) => plugin === null && !required.includes(id));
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
      {choices.length === 0 && required.length > 0 ? null : choices.length === 0 ? (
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
            put.mutate([...selected.filter((id) => !required.includes(id)), ...required]);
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
