import type { ConnectorView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, Button, Card, CardContent, EmptyState, PageHeader } from '@yoke/ui';
import { Plug, Plus } from 'lucide-react';
import { useConnectors } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { EnabledBadge, Facts } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { connectionFacts, credentialFacts, hasToolChanges, toolCount } from './connector-status.tsx';
import { SCOPE_NAMES } from './connectors.ts';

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
        actions={add}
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
            <ul aria-label="Connectors" className="grid gap-4">
              {items.map((connector) => (
                <ConnectorRow key={connector.id} connector={connector} />
              ))}
            </ul>
          )
        }
      </Loaded>
    </>
  );
}

function ConnectorRow({ connector }: { connector: ConnectorView }) {
  const { slug } = useOrg();
  const { id, name, displayName, scope, status, plugin, discovery } = connector;
  return (
    <li>
      <Card className="relative transition-colors hover:bg-muted/50">
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="min-w-0 text-base font-semibold">
              <Link
                to="/o/$orgSlug/settings/connectors/$connectorId"
                params={{ orgSlug: slug, connectorId: id }}
                // The whole card is the target; the link itself stays the only control in it.
                className="rounded-sm wrap-anywhere after:absolute after:inset-0"
              >
                {displayName}
              </Link>
            </h2>
            <span className="font-mono text-xs text-muted-foreground">{name}</span>
            <span className="flex flex-wrap gap-2 sm:ml-auto">
              {hasToolChanges(discovery) && <Badge variant="info">Tools changed</Badge>}
              {discovery.problem !== null && <Badge variant="destructive">Last refresh failed</Badge>}
              {plugin && <Badge variant="secondary">Of the plugin {plugin.name}</Badge>}
              <Badge variant="outline">{SCOPE_NAMES[scope]}</Badge>
              <EnabledBadge disabled={status === 'disabled'} />
            </span>
          </div>
          <Facts
            wide
            label={`About ${displayName}`}
            facts={[
              ...connectionFacts(connector),
              ...credentialFacts(connector),
              {
                name: 'Tools',
                value: discovery.refreshedAt === null ? 'Not listed yet' : toolCount(discovery.toolCount),
              },
            ]}
          />
        </CardContent>
      </Card>
    </li>
  );
}
