import type { EventDeliveryView, EventSubscriptionView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, Button, RelativeTime, toast } from '@yoke/ui';
import { errorMessage } from '../../api/api-error.ts';
import { useEventDeliveries, useRedeliver } from '../../api/automation-queries.ts';
import { sentence } from '../../lib/format.ts';
import { useCursorPages } from '../../lib/use-cursor-pages.ts';
import { useOrg } from '../shell/org-context.ts';
import { DeliveryList } from './delivery-list.tsx';
import { EVENT_DELIVERY_STATUS, redeliveryProblem } from './events.ts';

export function EventDeliveries({ subscription }: { subscription: EventSubscriptionView }) {
  const { slug } = useOrg();
  const pages = useCursorPages();
  const deliveries = useEventDeliveries(slug, subscription.id, pages.cursor);
  return (
    <DeliveryList
      description="What was sent in the last 30 days, newest first."
      empty="Nothing was sent yet. The next event that fits appears here."
      query={deliveries}
      pages={pages}
    >
      {(delivery) => <Delivery key={delivery.id} delivery={delivery} subscription={subscription} />}
    </DeliveryList>
  );
}

function Delivery({
  delivery,
  subscription,
}: {
  delivery: EventDeliveryView;
  subscription: EventSubscriptionView;
}) {
  const { slug } = useOrg();
  const redeliver = useRedeliver(slug, subscription.id);
  const { id, eventId, eventType, sessionId, status, attempts, responseStatus, error, nextAttemptAt } =
    delivery;
  const problem = redeliveryProblem(delivery, subscription);
  return (
    <li className="grid grid-cols-1 gap-2 px-5 py-4 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Badge variant={EVENT_DELIVERY_STATUS[status].variant}>{EVENT_DELIVERY_STATUS[status].label}</Badge>
        <span className="min-w-0 font-mono text-xs wrap-anywhere">{eventType}</span>
        {delivery.redeliveryOf !== null && <Badge variant="outline">Sent again</Badge>}
        <RelativeTime value={delivery.createdAt} className="text-xs text-muted-foreground sm:ml-auto" />
      </div>
      {error !== null && <p className="wrap-anywhere">{sentence(error)}</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          {attempts} {attempts === 1 ? 'attempt' : 'attempts'}
        </span>
        {attempts > 0 && (
          <span>
            {responseStatus === null ? 'No answer' : `Last answer: status ${String(responseStatus)}`}
          </span>
        )}
        {status === 'pending' && nextAttemptAt !== null && (
          <span>
            Next attempt <RelativeTime value={nextAttemptAt} />
          </span>
        )}
        <Link
          to="/o/$orgSlug/sessions/$sessionId"
          params={{ orgSlug: slug, sessionId }}
          aria-label={`Open the session of ${eventType}, event ${eventId}`}
          className="touch-target relative rounded-sm text-foreground underline underline-offset-4"
        >
          Open the session
        </Link>
        <span className="flex flex-wrap items-center gap-2 sm:ml-auto">
          {problem !== null && <span id={`${id}-why`}>{problem}</span>}
          <Button
            variant="outline"
            size="sm"
            loading={redeliver.isPending}
            disabled={problem !== null}
            aria-label={`Redeliver ${eventType}, event ${eventId}`}
            aria-describedby={problem === null ? undefined : `${id}-why`}
            onClick={() => {
              redeliver.mutate(id, {
                onSuccess: () => {
                  toast({ variant: 'success', title: 'It is being sent again' });
                },
                onError: (failure) => {
                  toast({
                    variant: 'destructive',
                    title: 'It was not sent again',
                    description: errorMessage(failure),
                  });
                },
              });
            }}
          >
            Redeliver
          </Button>
        </span>
      </div>
    </li>
  );
}
