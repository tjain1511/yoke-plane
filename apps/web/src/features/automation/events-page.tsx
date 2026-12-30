import type { EventSubscriptionView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, Button, Card, CardContent, EmptyState, PageHeader } from '@yoke/ui';
import { BellRing, Plus } from 'lucide-react';
import { useSubscriptions } from '../../api/automation-queries.ts';
import { useProjects } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { EnabledBadge, Facts } from '../settings/provider-status.tsx';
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
        actions={add}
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
            <ul aria-label="Subscriptions" className="grid gap-4">
              {items.map((subscription) => (
                <SubscriptionRow key={subscription.id} subscription={subscription} />
              ))}
            </ul>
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
    <li>
      <Card className="relative transition-colors hover:bg-muted/50">
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="min-w-0 text-base font-semibold">
              <Link
                to="/o/$orgSlug/settings/automation/events/$subscriptionId"
                params={{ orgSlug: slug, subscriptionId: id }}
                // The whole card is the target; the link itself stays the only control in it.
                className="rounded-sm wrap-anywhere after:absolute after:inset-0"
              >
                {name}
              </Link>
            </h2>
            <span className="flex flex-wrap gap-2 sm:ml-auto">
              {includeContent && <Badge variant="outline">With content</Badge>}
              {disabledReason === 'failures' ? (
                <Badge variant="destructive">Disabled after failures</Badge>
              ) : (
                <EnabledBadge disabled={!enabled} />
              )}
            </span>
          </div>
          <Facts
            label={`About ${name}`}
            facts={[
              { name: 'URL', value: <span className="wrap-anywhere">{url}</span> },
              { name: 'Events', value: eventTypes.join(', ') },
              {
                name: 'Project',
                value:
                  projectId === null
                    ? 'All projects'
                    : (projects.data?.items.find((project) => project.id === projectId)?.name ?? '…'),
              },
            ]}
          />
        </CardContent>
      </Card>
    </li>
  );
}
