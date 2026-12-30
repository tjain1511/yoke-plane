import type { WebhookDeliveryView, WebhookEndpointView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, CodeBlock, CollapsibleCard, RelativeTime } from '@yoke/ui';
import { useWebhookDeliveries } from '../../api/automation-queries.ts';
import { sentence } from '../../lib/format.ts';
import { useCursorPages } from '../../lib/use-cursor-pages.ts';
import { useOrg } from '../shell/org-context.ts';
import { DeliveryList } from './delivery-list.tsx';
import { DELIVERY_STATUS } from './webhooks.ts';

export function WebhookDeliveries({ webhook }: { webhook: WebhookEndpointView }) {
  const { slug } = useOrg();
  const pages = useCursorPages();
  const deliveries = useWebhookDeliveries(slug, webhook.id, pages.cursor);
  return (
    <DeliveryList
      description="What arrived in the last 30 days, newest first. Requests with a wrong signature are not listed."
      empty="Nothing has arrived yet. Send a signed delivery to try it."
      query={deliveries}
      pages={pages}
    >
      {(delivery) => <Delivery key={delivery.id} delivery={delivery} />}
    </DeliveryList>
  );
}

const times = (count: number) => (count === 1 ? 'once' : `${String(count)} times`);

function Delivery({ delivery }: { delivery: WebhookDeliveryView }) {
  const { slug } = useOrg();
  const { externalId, status, sessionId, error, attempts, duplicates, payloadExcerpt, receivedAt } = delivery;
  return (
    <li className="grid grid-cols-1 gap-2 px-5 py-4 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Badge variant={DELIVERY_STATUS[status].variant}>{DELIVERY_STATUS[status].label}</Badge>
        <span className="min-w-0 font-mono text-xs wrap-anywhere">{externalId}</span>
        <RelativeTime value={receivedAt} className="text-xs text-muted-foreground sm:ml-auto" />
      </div>
      {error && (
        <p>
          {sentence(error.message)}{' '}
          <span className="text-muted-foreground">
            {error.retryable
              ? 'It can work when it is sent again.'
              : 'Sending it again does not help: something has to be changed first, and then it needs a new ID.'}
          </span>
        </p>
      )}
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {sessionId && (
          <Link
            to="/o/$orgSlug/sessions/$sessionId"
            params={{ orgSlug: slug, sessionId }}
            aria-label={`Open the session of ${externalId}`}
            className="touch-target relative rounded-sm text-foreground underline underline-offset-4"
          >
            Open the session
          </Link>
        )}
        {attempts > 1 && <span>Tried {times(attempts)}</span>}
        {duplicates > 0 && <span>Came again {times(duplicates)}, and started nothing</span>}
      </p>
      {payloadExcerpt !== null && (
        <CollapsibleCard summary={<span className="text-xs">Start of the payload</span>}>
          <CodeBlock title="Payload" code={payloadExcerpt} wrap className="max-h-64" />
        </CollapsibleCard>
      )}
    </li>
  );
}
