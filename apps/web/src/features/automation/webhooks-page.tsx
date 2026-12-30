import type { WebhookEndpointView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, Button, Card, CardContent, EmptyState, PageHeader } from '@yoke/ui';
import { Plus, Webhook } from 'lucide-react';
import { useWebhooks } from '../../api/automation-queries.ts';
import { useProjects } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { EnabledBadge, Facts } from '../settings/provider-status.tsx';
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
        actions={add}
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
            <ul aria-label="Webhooks" className="grid gap-4">
              {items.map((webhook) => (
                <WebhookRow key={webhook.id} webhook={webhook} />
              ))}
            </ul>
          )
        }
      </Loaded>
    </>
  );
}

function WebhookRow({ webhook }: { webhook: WebhookEndpointView }) {
  const { slug } = useOrg();
  const projects = useProjects(slug);
  const { id, name, path, projectId, harness, mode, enabled, owner } = webhook;
  return (
    <li>
      <Card className="relative transition-colors hover:bg-muted/50">
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="min-w-0 text-base font-semibold">
              <Link
                to="/o/$orgSlug/settings/automation/webhooks/$webhookId"
                params={{ orgSlug: slug, webhookId: id }}
                // The whole card is the target; the link itself stays the only control in it.
                className="rounded-sm wrap-anywhere after:absolute after:inset-0"
              >
                {name}
              </Link>
            </h2>
            <span className="flex flex-wrap gap-2 sm:ml-auto">
              <Badge variant="outline">{HARNESS_NAMES[harness]}</Badge>
              <EnabledBadge disabled={!enabled} />
            </span>
          </div>
          <Facts
            label={`About ${name}`}
            facts={[
              {
                name: 'Project',
                value: projects.data?.items.find((item) => item.id === projectId)?.name ?? '…',
              },
              { name: 'Starts', value: MODE_NAMES[mode] },
              { name: 'Sessions belong to', value: owner?.displayName ?? 'A former member' },
              { name: 'Path', value: <code className="font-mono text-xs wrap-anywhere">{path}</code> },
            ]}
          />
        </CardContent>
      </Card>
    </li>
  );
}
