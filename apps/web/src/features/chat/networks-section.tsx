import type { MachineNetworkView, Session } from '@yoke/contracts';
import { Badge, Button, StatusText } from '@yoke/ui';
import { errorMessage } from '../../api/api-error.ts';
import { useJoinSessionNetworks, useSessionNetworks } from '../../api/secrets-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { sentence } from '../../lib/format.ts';
import { DetailsSection } from './details-section.tsx';

/** The private networks that the machine is in. Only while it is awake: a machine that sleeps has left. */
export function NetworksSection({
  org,
  session,
  access,
  machineStatus,
}: {
  org: string;
  session: Session;
  access: SessionAccess;
  /** Read again when it changes. */
  machineStatus: string | null;
}) {
  const networks = useSessionNetworks(org, session.id, machineStatus);
  const join = useJoinSessionNetworks(org, session.id);
  const items = networks.data?.items ?? [];
  if (items.length === 0) return null;
  const canJoin = access === 'write' && session.status === 'open';
  return (
    <DetailsSection title="Private networks">
      <ul aria-label="Private networks" className="grid grid-cols-1 gap-3">
        {items.map((network) => (
          <Network key={network.sourceId} network={network} />
        ))}
      </ul>
      {canJoin && items.some(({ state }) => state === 'failed') && (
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
    </DetailsSection>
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
