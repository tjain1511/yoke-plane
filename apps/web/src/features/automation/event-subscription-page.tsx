import type { EventSubscriptionView } from '@yoke/contracts';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { Alert, Button, EmptyState, Facts, PageHeader, Panel, Section, toast } from '@yoke/ui';
import { BellRing } from 'lucide-react';
import { useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import {
  useRemoveSubscription,
  useSubscription,
  useUpdateSubscription,
} from '../../api/automation-queries.ts';
import { useProjects } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { EndingActions } from '../settings/ending-actions.tsx';
import { EnabledBadge } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { EventDeliveries } from './event-deliveries.tsx';
import { EventSubscriptionForm } from './event-subscription-form.tsx';
import { subscriptionValues } from './events.ts';

export function EventSubscriptionPage() {
  useDocumentTitle('Event subscription');
  const { access } = useOrg();
  if (!access.manageAutomation) return <NoPermission need="the admin role to manage event subscriptions" />;
  return <LoadSubscription />;
}

function LoadSubscription() {
  const { subscriptionId } = useParams({ from: '/o/$orgSlug/settings/automation/events/$subscriptionId' });
  const { slug } = useOrg();
  const subscription = useSubscription(slug, subscriptionId);
  if (hasCode(subscription.error, 'not_found') || hasCode(subscription.error, 'validation_failed')) {
    return (
      <EmptyState
        headingAs="h1"
        icon={BellRing}
        title="Subscription not found"
        description="It may have been deleted."
        action={
          <Button asChild variant="outline">
            <Link to="/o/$orgSlug/settings/automation/events" params={{ orgSlug: slug }}>
              All subscriptions
            </Link>
          </Button>
        }
      />
    );
  }
  return (
    <Loaded query={subscription} failure="The subscription could not be loaded" headingAs="h1">
      {(data) => <Details subscription={data} />}
    </Loaded>
  );
}

function Details({ subscription }: { subscription: EventSubscriptionView }) {
  const { slug } = useOrg();
  const update = useUpdateSubscription(slug, subscription.id);
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState<'disable' | 'delete' | null>(null);
  const { name, enabled } = subscription;
  const close = () => {
    setOpen(null);
  };
  const stopEditing = () => {
    update.reset();
    setEditing(false);
  };
  const enable = () => {
    update.mutate(
      { enabled: true },
      {
        onError: (error) => {
          toast({
            variant: 'destructive',
            title: 'The subscription was not enabled',
            description: errorMessage(error),
          });
        },
      },
    );
  };
  return (
    <>
      <PageHeader
        title={name}
        status={<EnabledBadge disabled={!enabled} />}
        actions={
          !editing && (
            <Button
              variant="outline"
              onClick={() => {
                update.reset();
                setEditing(true);
              }}
            >
              Edit
            </Button>
          )
        }
        action={
          !editing &&
          !enabled && (
            <Button loading={update.isPending && update.variables.enabled === true} onClick={enable}>
              Enable
            </Button>
          )
        }
      />
      {editing ? (
        <div className="max-w-3xl">
          <EventSubscriptionForm
            initial={subscriptionValues(subscription)}
            submitLabel="Save"
            failure="The subscription was not changed"
            isPending={update.isPending}
            error={update.error}
            cancel={
              <Button variant="outline" onClick={stopEditing}>
                Cancel
              </Button>
            }
            onSubmit={({ enabled: _enabled, secret: _secret, ...change }) => {
              // Whether it is enabled has a button of its own.
              update.mutate(change, {
                onSuccess: () => {
                  toast({ variant: 'success', title: `${change.name} was changed` });
                  stopEditing();
                },
              });
            }}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-8">
          <Health subscription={subscription} />
          <About subscription={subscription} />
          <EventDeliveries subscription={subscription} />
          <EndingActions
            what="this subscription"
            disable={
              enabled && {
                description: 'Nothing is sent until it is enabled again, and not later either.',
                onClick: () => {
                  setOpen('disable');
                },
              }
            }
            remove={{
              description: 'Nothing is sent to its URL any more, and its deliveries are no longer shown.',
              onClick: () => {
                setOpen('delete');
              },
            }}
          />
        </div>
      )}
      {open === 'disable' && (
        <ConfirmDialog
          title={`Disable ${name}?`}
          action="Disable"
          isPending={update.isPending}
          error={update.error}
          onClose={close}
          onConfirm={() => {
            update.mutate({ enabled: false }, { onSuccess: close });
          }}
        >
          Nothing is sent until you enable it again. What happens meanwhile is not sent later.
        </ConfirmDialog>
      )}
      {open === 'delete' && <DeleteDialog subscription={subscription} onClose={close} />}
    </>
  );
}

function Health({ subscription }: { subscription: EventSubscriptionView }) {
  const { enabled, disabledReason, consecutiveFailures } = subscription;
  if (disabledReason === 'failures') {
    return (
      <Alert variant="destructive" title="Disabled automatically after repeated failures">
        The receiver did not accept {consecutiveFailures} attempts in a row, so nothing is sent any more. Look
        at the deliveries below, repair the receiver, and then enable the subscription.
      </Alert>
    );
  }
  if (!enabled) {
    return (
      <Alert title="Nothing is sent while this subscription is disabled">
        What happens meanwhile is not sent later.
      </Alert>
    );
  }
  if (consecutiveFailures > 0) {
    return (
      <Alert variant="warning" title="The receiver has problems">
        {consecutiveFailures === 1
          ? 'The last attempt failed.'
          : `The last ${String(consecutiveFailures)} attempts failed.`}{' '}
        After 20 in a row the subscription is disabled.
      </Alert>
    );
  }
  return null;
}

function About({ subscription }: { subscription: EventSubscriptionView }) {
  const { slug } = useOrg();
  const projects = useProjects(slug);
  const { url, eventTypes, projectId, includeContent } = subscription;
  return (
    <Section title="What it sends">
      <Panel>
        <Facts
          label="What it sends"
          facts={[
            { name: 'URL', value: <span className="wrap-anywhere">{url}</span> },
            { name: 'Events', value: eventTypes.join(', ') },
            {
              name: 'Project',
              value:
                projectId === null
                  ? 'All projects'
                  : (projects.data?.items.find(({ id }) => id === projectId)?.name ??
                    (projects.data ? 'Removed' : '…')),
            },
            {
              name: 'Content',
              value: includeContent
                ? 'With the agent’s last message, reasons of failures and arguments of approvals'
                : 'Only IDs and statuses',
            },
          ]}
        />
        <p className="text-sm text-muted-foreground">
          Check the header <code className="font-mono text-xs">Yoke-Signature</code> with the signing secret.
          The same event can come twice, with the same ID in{' '}
          <code className="font-mono text-xs">Yoke-Event-Id</code>.
        </p>
      </Panel>
    </Section>
  );
}

function DeleteDialog({
  subscription: { id, name },
  onClose,
}: {
  subscription: EventSubscriptionView;
  onClose: () => void;
}) {
  const { slug } = useOrg();
  const navigate = useNavigate();
  const remove = useRemoveSubscription(slug, id);
  return (
    <ConfirmDialog
      title={`Delete ${name}?`}
      action="Delete"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        remove.mutate(undefined, {
          onSuccess: () => {
            toast({ variant: 'success', title: `${name} was deleted` });
            void navigate({ to: '/o/$orgSlug/settings/automation/events', params: { orgSlug: slug } });
          },
        });
      }}
    >
      Nothing is sent to its URL any more, and its deliveries are no longer shown. This cannot be undone.
    </ConfirmDialog>
  );
}
