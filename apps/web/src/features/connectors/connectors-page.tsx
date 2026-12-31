import type { ConnectorView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, Button, EmptyState, List, ListRow, PageHeader } from '@yoke/ui';
import { Plug, Plus } from 'lucide-react';
import { useConnectors } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { EnabledBadge } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { CredentialBadge, hasToolChanges, toolCount } from './connector-status.tsx';
import { SCOPE_NAMES, TRANSPORT_NAMES } from './connectors.ts';

export function ConnectorsPage() {
  useDocumentTitle('Connectors');
  const { access } = useOrg();
  if (!access.useConnectors) return <NoPermission need="the member role to use connectors" />;
  return <Connectors />;
}

function Connectors() {
  const { slug } = useOrg();
  const connectors = useConnectors(slug);
  const add = (
    <Button asChild>
      <Link to="/o/$orgSlug/settings/connectors/new" params={{ orgSlug: slug }}>
        <Plus aria-hidden />
        Add connector
      </Link>
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Connectors"
        description="MCP servers that agents can call: those of the organization, and your own."
        action={connectors.data?.items.length === 0 ? undefined : add}
      />
      <Loaded query={connectors} failure="The connectors could not be loaded">
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState
              headingAs="h2"
              icon={Plug}
              title="No connector yet"
              description="A connector gives agents tools of another system, for example an issue tracker."
              action={add}
            />
          ) : (
            <List label="Connectors">
              {items.map((connector) => (
                <ConnectorRow key={connector.id} connector={connector} />
              ))}
            </List>
          )
        }
      </Loaded>
    </>
  );
}

function ConnectorRow({ connector }: { connector: ConnectorView }) {
  const { slug } = useOrg();
  const { id, name, displayName, scope, status, plugin, discovery, transport } = connector;
  return (
    <ListRow
      linked
      title={
        <Link to="/o/$orgSlug/settings/connectors/$connectorId" params={{ orgSlug: slug, connectorId: id }}>
          {displayName}
        </Link>
      }
      status={
        <>
          <Badge variant="outline">{SCOPE_NAMES[scope]}</Badge>
          <EnabledBadge disabled={status === 'disabled'} />
          <CredentialBadge connector={connector} />
          {hasToolChanges(discovery) && <Badge variant="info">Tools changed</Badge>}
          {discovery.problem !== null && <Badge variant="destructive">Last refresh failed</Badge>}
        </>
      }
      meta={[
        <span key="name" className="font-mono">
          {name}
        </span>,
        TRANSPORT_NAMES[transport],
        discovery.refreshedAt === null ? 'Tools not listed yet' : toolCount(discovery.toolCount),
        plugin && `Of the plugin ${plugin.name}`,
      ]}
    />
  );
}
