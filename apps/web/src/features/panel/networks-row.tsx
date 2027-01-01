import type { MachineNetworkView, Session } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, Button, LoadingRows, StatusText } from '@yoke/ui';
import { Network as NetworkIcon } from 'lucide-react';
import { errorMessage } from '../../api/api-error.ts';
import { useJoinSessionNetworks, useSessionNetworks } from '../../api/secrets-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { sentence } from '../../lib/format.ts';
import { useOrg } from '../shell/org-context.ts';
import { ExpandableRow, namesOf, type RowState } from './panel-row.tsx';

/** The private networks that the machine is in. Only while it is awake: a machine that sleeps has left. */
export function NetworksRow({
  org,
  session,
  access,
  machineStatus,
  open,
  onOpenChange,
  ...row
}: Omit<RowState, 'open'> & {
  /** Undefined: nobody opened or closed it yet. */
  open: boolean | undefined;
  org: string;
  session: Session;
  access: SessionAccess;
  /** Read again when it changes. */
  machineStatus: string | null;
}) {
  const networks = useSessionNetworks(org, session.id, machineStatus);
  const join = useJoinSessionNetworks(org, session.id);
  const items = networks.data?.items ?? [];
  const canJoin = access === 'write' && session.status === 'open';
  if (items.length === 0 && !canJoin) return null;
  const failed = items.some(({ state }) => state === 'failed');
  return (
    <ExpandableRow
      {...row}
      // What went wrong is said without being asked.
      open={open ?? failed}
      onOpenChange={onOpenChange}
      icon={NetworkIcon}
      label="Private networks"
      summary={
        networks.isLoading ? '' : networks.isError ? 'Not loaded' : namesOf(items.map(({ name }) => name))
      }
      count={items.length}
      problem={failed ? 'Not connected' : networks.isError ? 'They could not be loaded' : null}
    >
      {items.length > 0 ? (
        <ul aria-label="Private networks" className="grid grid-cols-1 gap-3">
          {items.map((network) => (
            <Network key={network.sourceId} network={network} />
          ))}
        </ul>
      ) : networks.isLoading ? (
        <LoadingRows label="Loading the private networks" rows={1} />
      ) : networks.isError ? (
        <p role="alert" className="text-destructive">
          {sentence(errorMessage(networks.error))}
        </p>
      ) : (
        <NoNetwork isRunning={machineStatus === 'running'} />
      )}
      {canJoin && failed && (
        <div>
          <Button
            size="sm"
            variant="outline"
            loading={join.isPending}
            onClick={() => {
              join.mutate();
            }}
          >
            Try again
          </Button>
        </div>
      )}
      {join.isError && (
        <p role="alert" className="text-xs text-destructive">
          {sentence(errorMessage(join.error))}
        </p>
      )}
    </ExpandableRow>
  );
}

/** A network is one of the connections, so it is chosen there. */
function NoNetwork({ isRunning }: { isRunning: boolean }) {
  const { slug } = useOrg();
  return (
    <p>
      {isRunning
        ? 'The machine is in no private network. '
        : 'The machine joins its private networks when it runs. '}
      Choose one under Connections, or{' '}
      <Link
        to="/o/$orgSlug/settings/secrets"
        params={{ orgSlug: slug }}
        className="rounded-sm underline underline-offset-4"
      >
        set one up
      </Link>
      .
    </p>
  );
}

function Network({ network }: { network: MachineNetworkView }) {
  const { name, state, problem, required, address, routes } = network;
  return (
    <li className="grid grid-cols-1 gap-1">
      <span className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 wrap-anywhere">{name}</span>
        <span role="status">
          {state === 'joining' ? (
            <StatusText className="text-xs">Joining…</StatusText>
          ) : (
            <Badge variant={state === 'connected' ? 'success' : 'warning'}>
              {state === 'connected' ? 'Connected' : 'Not connected'}
            </Badge>
          )}
        </span>
      </span>
      {state === 'failed' ? (
        <span className="text-xs text-muted-foreground wrap-anywhere">
          {sentence(problem ?? '')}{' '}
          {required ? 'Turns do not start without it.' : 'The session goes on without it.'}
        </span>
      ) : (
        <span className="text-xs text-muted-foreground wrap-anywhere">
          Routes <code className="font-mono">{routes.join(', ')}</code>
          {address !== null && (
            <>
              , as <code className="font-mono">{address}</code>
            </>
          )}
        </span>
      )}
    </li>
  );
}
