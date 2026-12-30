import type { CreatedEventSubscription } from '@yoke/contracts';
import { Link, useNavigate } from '@tanstack/react-router';
import { Breadcrumb, BreadcrumbItem, Button, PageHeader } from '@yoke/ui';
import { useState } from 'react';
import { useCreateSubscription } from '../../api/automation-queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { EventSubscriptionForm } from './event-subscription-form.tsx';
import { NEW_SUBSCRIPTION } from './events.ts';
import { OneTimeSecret } from './one-time-secret.tsx';

export function NewEventSubscriptionPage() {
  useDocumentTitle('Create a subscription');
  const { access } = useOrg();
  if (!access.manageAutomation) return <NoPermission need="the admin role to manage event subscriptions" />;
  return <NewSubscription />;
}

function NewSubscription() {
  const { slug } = useOrg();
  const navigate = useNavigate();
  const create = useCreateSubscription(slug);
  // The only place that holds the secret. It goes when the dialog closes.
  const [created, setCreated] = useState<CreatedEventSubscription | null>(null);
  return (
    <div className="max-w-3xl">
      <Breadcrumb className="mb-3">
        <BreadcrumbItem>
          <Link to="/o/$orgSlug/settings/automation/events" params={{ orgSlug: slug }}>
            Events
          </Link>
        </BreadcrumbItem>
        <BreadcrumbItem current>Create subscription</BreadcrumbItem>
      </Breadcrumb>
      <PageHeader
        title="Create a subscription"
        description="The receiver answers with a 2xx status within 10 seconds. Otherwise the event is sent again, 10 times in all."
      />
      <EventSubscriptionForm
        initial={NEW_SUBSCRIPTION}
        submitLabel="Create subscription"
        failure="The subscription was not created"
        isPending={create.isPending}
        error={create.error}
        cancel={
          <Button asChild variant="outline">
            <Link to="/o/$orgSlug/settings/automation/events" params={{ orgSlug: slug }}>
              Cancel
            </Link>
          </Button>
        }
        onSubmit={(input) => void create.run(input, { onSuccess: setCreated })}
      />
      {created && (
        <OneTimeSecret
          title={`${created.name} is ready`}
          description="The receiver checks the header Yoke-Signature with this secret, to know that an event is from here."
          values={[{ label: 'Signing secret', value: created.secret }]}
          whenLost="If you lose it, delete this subscription and create another one."
          onClose={() => {
            setCreated(null);
            void navigate({
              to: '/o/$orgSlug/settings/automation/events/$subscriptionId',
              params: { orgSlug: slug, subscriptionId: created.id },
              replace: true,
            });
          }}
        />
      )}
    </div>
  );
}
