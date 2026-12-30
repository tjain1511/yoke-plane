import type { CreatedWebhookEndpoint } from '@yoke/contracts';
import { Link, useNavigate } from '@tanstack/react-router';
import { Breadcrumb, BreadcrumbItem, Button, PageHeader } from '@yoke/ui';
import { useState } from 'react';
import { useCreateWebhook } from '../../api/automation-queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { OneTimeSecret } from './one-time-secret.tsx';
import { WebhookForm } from './webhook-form.tsx';
import { NEW_WEBHOOK } from './webhook-values.ts';
import { webhookUrl } from './webhooks.ts';

export function NewWebhookPage() {
  useDocumentTitle('Create a webhook');
  const { access } = useOrg();
  if (!access.manageAutomation) return <NoPermission need="the admin role to manage webhooks" />;
  return <NewWebhook />;
}

function NewWebhook() {
  const { slug } = useOrg();
  const navigate = useNavigate();
  const create = useCreateWebhook(slug);
  // The only place that holds the secret. It goes when the dialog closes.
  const [created, setCreated] = useState<CreatedWebhookEndpoint | null>(null);
  return (
    <div className="max-w-4xl">
      <Breadcrumb className="mb-3">
        <BreadcrumbItem>
          <Link to="/o/$orgSlug/settings/automation/webhooks" params={{ orgSlug: slug }}>
            Webhooks
          </Link>
        </BreadcrumbItem>
        <BreadcrumbItem current>Create webhook</BreadcrumbItem>
      </Breadcrumb>
      <PageHeader
        title="Create a webhook"
        description="Its sessions belong to you, and can do what your role allows at that time."
      />
      <WebhookForm
        initial={NEW_WEBHOOK}
        exists={false}
        submitLabel="Create webhook"
        failure="The webhook was not created"
        isPending={create.isPending}
        error={create.error}
        cancel={
          <Button asChild variant="outline">
            <Link to="/o/$orgSlug/settings/automation/webhooks" params={{ orgSlug: slug }}>
              Cancel
            </Link>
          </Button>
        }
        onSubmit={(input) => void create.run(input, { onSuccess: setCreated })}
      />
      {created && (
        <OneTimeSecret
          title={`${created.name} is ready`}
          description="Give both to the other system. It signs every request with the secret."
          values={[
            { label: 'Address', value: webhookUrl(window.location.origin, created) },
            { label: 'Signing secret', value: created.secret },
          ]}
          whenLost="If you lose it, make a new one on the page of the webhook."
          onClose={() => {
            setCreated(null);
            void navigate({
              to: '/o/$orgSlug/settings/automation/webhooks/$webhookId',
              params: { orgSlug: slug, webhookId: created.id },
              replace: true,
            });
          }}
        />
      )}
    </div>
  );
}
