import type { EventSubscriptionView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, Button, EmptyState, List, ListRow, PageHeader } from '@yoke/ui';
import { BellRing, Plus } from 'lucide-react';
import { useSubscriptions } from '../../api/automation-queries.ts';
import { useProjects } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { EnabledBadge } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';

export function EventsPage() {
  useDocumentTitle('Events');
  const { access } = useOrg();
  if (!access.manageAutomation) return <NoPermission need="the admin role to manage event subscriptions" />;
  return <Subscriptions />;
}

function Subscriptions() {
  const { slug } = useOrg();
  const subscriptions = useSubscriptions(slug);
  const add = (
    <Button asChild>
      <Link to="/o/$orgSlug/settings/automation/events/new" params={{ orgSlug: slug }}>
        <Plus aria-hidden />
        Create subscription
      </Link>
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Events"
        description="Tells other systems when something happens in a session. Every event is a signed request to a URL of yours."
        action={subscriptions.data?.items.length === 0 ? undefined : add}
      />
      <Loaded query={subscriptions} failure="The subscriptions could not be loaded">
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState
              headingAs="h2"
              icon={BellRing}
              title="No subscription yet"
              description="Subscribe a URL, for example to hear when an agent is done or needs an approval."
              action={add}
            />
          ) : (
            <List label="Subscriptions">
              {items.map((subscription) => (
                <SubscriptionRow key={subscription.id} subscription={subscription} />
              ))}
            </List>
          )
        }
      </Loaded>
    </>
  );
}

function SubscriptionRow({ subscription }: { subscription: EventSubscriptionView }) {
  const { slug } = useOrg();
  const projects = useProjects(slug);
  const { id, name, url, eventTypes, projectId, includeContent, enabled, disabledReason } = subscription;
  return (
    <ListRow
      linked
      title={
        <Link
          to="/o/$orgSlug/settings/automation/events/$subscriptionId"
          params={{ orgSlug: slug, subscriptionId: id }}
        >
          {name}
        </Link>
      }
      status={
        <>
          {disabledReason === 'failures' ? (
            <Badge variant="destructive">Disabled after failures</Badge>
          ) : (
            <EnabledBadge disabled={!enabled} />
          )}
          {includeContent && <Badge variant="outline">With content</Badge>}
        </>
      }
      meta={[
        url,
        eventTypes.join(', '),
        projectId === null
          ? 'All projects'
          : (projects.data?.items.find((project) => project.id === projectId)?.name ?? '…'),
      ]}
    />
  );
}
