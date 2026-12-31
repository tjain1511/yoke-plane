import type { WebhookEndpointView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Button, EmptyState, List, ListRow, PageHeader } from '@yoke/ui';
import { Plus, Webhook } from 'lucide-react';
import { useWebhooks } from '../../api/automation-queries.ts';
import { useProjects } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { EnabledBadge } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { MODE_NAMES } from './webhooks.ts';

export function WebhooksPage() {
  useDocumentTitle('Webhooks');
  const { access } = useOrg();
  if (!access.manageAutomation) return <NoPermission need="the admin role to manage webhooks" />;
  return <Webhooks />;
}

function Webhooks() {
  const { slug } = useOrg();
  const webhooks = useWebhooks(slug);
  const add = (
    <Button asChild>
      <Link to="/o/$orgSlug/settings/automation/webhooks/new" params={{ orgSlug: slug }}>
        <Plus aria-hidden />
        Create webhook
      </Link>
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Webhooks"
        description="Other systems send signed requests here, and each one starts or continues a session."
        action={webhooks.data?.items.length === 0 ? undefined : add}
      />
      <Loaded query={webhooks} failure="The webhooks could not be loaded">
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState
              headingAs="h2"
              icon={Webhook}
              title="No webhook yet"
              description="With a webhook, a new issue or a failed build can start an agent without anybody at the keyboard."
              action={add}
            />
          ) : (
            <List label="Webhooks">
              {items.map((webhook) => (
                <WebhookRow key={webhook.id} webhook={webhook} />
              ))}
            </List>
          )
        }
      </Loaded>
    </>
  );
}

function WebhookRow({ webhook }: { webhook: WebhookEndpointView }) {
  const { slug } = useOrg();
  const projects = useProjects(slug);
  const { id, name, projectId, harness, mode, enabled, owner } = webhook;
  return (
    <ListRow
      linked
      title={
        <Link
          to="/o/$orgSlug/settings/automation/webhooks/$webhookId"
          params={{ orgSlug: slug, webhookId: id }}
        >
          {name}
        </Link>
      }
      status={<EnabledBadge disabled={!enabled} />}
      meta={[
        projects.data?.items.find((item) => item.id === projectId)?.name ?? '…',
        HARNESS_NAMES[harness],
        MODE_NAMES[mode],
        `Sessions belong to ${owner?.displayName ?? 'a former member'}`,
      ]}
    />
  );
}
