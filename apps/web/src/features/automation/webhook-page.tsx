import type { CreatedWebhookEndpoint, WebhookEndpointView } from '@yoke/contracts';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import {
  Alert,
  Badge,
  Breadcrumb,
  BreadcrumbItem,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CodeBlock,
  EmptyState,
  PageHeader,
  toast,
} from '@yoke/ui';
import { Webhook } from 'lucide-react';
import { useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import {
  useAccountPools,
  useRemoveWebhook,
  useRotateWebhookSecret,
  useUpdateWebhook,
  useWebhook,
} from '../../api/automation-queries.ts';
import { useConnectors, useHarnesses, useProjects, useProviderProfiles } from '../../api/queries.ts';
import { formatDateTime } from '../../lib/format.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { providerTitle } from '../providers/providers.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { EnabledBadge, type Fact, Facts } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { OneTimeSecret } from './one-time-secret.tsx';
import { WebhookDeliveries } from './webhook-deliveries.tsx';
import { WebhookForm } from './webhook-form.tsx';
import { valuesOf } from './webhook-values.ts';
import { MODE_NAMES, SCHEME_NAMES, signingExample, webhookUrl } from './webhooks.ts';

export function WebhookPage() {
  useDocumentTitle('Webhook');
  const { access } = useOrg();
  if (!access.manageAutomation) return <NoPermission need="the admin role to manage webhooks" />;
  return <LoadWebhook />;
}

function LoadWebhook() {
  const { webhookId } = useParams({ from: '/o/$orgSlug/settings/automation/webhooks/$webhookId' });
  const { slug } = useOrg();
  const webhook = useWebhook(slug, webhookId);
  if (hasCode(webhook.error, 'not_found') || hasCode(webhook.error, 'validation_failed')) {
    return (
      <EmptyState
        headingAs="h1"
        icon={Webhook}
        title="Webhook not found"
        description="It may have been deleted."
        action={
          <Button asChild variant="outline">
            <Link to="/o/$orgSlug/settings/automation/webhooks" params={{ orgSlug: slug }}>
              All webhooks
            </Link>
          </Button>
        }
      />
    );
  }
  return (
    <Loaded query={webhook} failure="The webhook could not be loaded" headingAs="h1">
      {(data) => <Details webhook={data} />}
    </Loaded>
  );
}

function Details({ webhook }: { webhook: WebhookEndpointView }) {
  const { slug } = useOrg();
  const update = useUpdateWebhook(slug, webhook.id);
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState<'disable' | 'rotate' | 'delete' | null>(null);
  // The only place that holds a new secret. It goes when the dialog closes.
  const [rotated, setRotated] = useState<CreatedWebhookEndpoint | null>(null);
  const { name, enabled, signatureScheme, deliveryIdHeader, previousSecretUntil } = webhook;
  const url = webhookUrl(window.location.origin, webhook);
  const close = () => {
    setOpen(null);
  };
  const stopEditing = () => {
    update.reset();
    setEditing(false);
  };

  return (
    <>
      <Breadcrumb className="mb-3">
        <BreadcrumbItem>
          <Link to="/o/$orgSlug/settings/automation/webhooks" params={{ orgSlug: slug }}>
            Webhooks
          </Link>
        </BreadcrumbItem>
        <BreadcrumbItem current>{name}</BreadcrumbItem>
      </Breadcrumb>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3 wrap-anywhere">
            {name}
            <EnabledBadge disabled={!enabled} />
          </span>
        }
        actions={
          !editing && (
            <>
              <Button
                variant="outline"
                onClick={() => {
                  update.reset();
                  setEditing(true);
                }}
              >
                Edit
              </Button>
              <Button
                variant="outline"
                loading={update.isPending && update.variables.enabled === true}
                onClick={() => {
                  if (enabled) {
                    setOpen('disable');
                    return;
                  }
                  update.mutate(
                    { enabled: true },
                    {
                      onError: (error) => {
                        toast({
                          variant: 'destructive',
                          title: 'The webhook was not enabled',
                          description: errorMessage(error),
                        });
                      },
                    },
                  );
                }}
              >
                {enabled ? 'Disable' : 'Enable'}
              </Button>
              <Button
                variant="outline"
                className="text-destructive"
                onClick={() => {
                  setOpen('delete');
                }}
              >
                Delete
              </Button>
            </>
          )
        }
      />
      {editing ? (
        <div className="max-w-4xl">
          <WebhookForm
            initial={valuesOf(webhook)}
            exists
            submitLabel="Save"
            failure="The webhook was not changed"
            isPending={update.isPending}
            error={update.error}
            cancel={
              <Button variant="outline" onClick={stopEditing}>
                Cancel
              </Button>
            }
            onSubmit={({ projectId: _project, harness: _harness, signatureScheme: _scheme, ...input }) => {
              // Whether it is enabled has a button of its own.
              const { enabled: _enabled, secret: _secret, ...change } = input;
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
        <div className="grid grid-cols-1 gap-6">
          {!enabled && (
            <Alert title="Every delivery is refused while this webhook is disabled">
              Most systems send it again later. You can enable the webhook at any time.
            </Alert>
          )}
          <Card>
            <CardHeader>
              <CardTitle as="h2">What it does</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-4">
              <About webhook={webhook} />
              <CodeBlock title="Message template" code={webhook.promptTemplate} wrap className="max-h-64" />
              <p className="text-sm text-muted-foreground">
                The text of a payload comes from outside and may try to give the agent orders. Give these
                sessions only the connectors they need.
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle as="h2">Address and signature</CardTitle>
              <CardDescription>
                {signatureScheme === 'github'
                  ? 'Enter the address and the secret in the webhook settings on GitHub, with the content type application/json.'
                  : 'The other system signs the time and the body of every request with the secret.'}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-4">
              <CodeBlock title="Address" code={url} wrap />
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setOpen('rotate');
                  }}
                >
                  Rotate secret
                </Button>
                {previousSecretUntil && (
                  <span className="text-sm text-muted-foreground">
                    The previous secret works until {formatDateTime(previousSecretUntil)}.
                  </span>
                )}
              </div>
              <CodeBlock
                title="Send a signed delivery"
                code={signingExample(url, signatureScheme, deliveryIdHeader)}
              />
            </CardContent>
          </Card>
          <WebhookDeliveries webhook={webhook} />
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
          Deliveries are refused until you enable it again. Sessions that it started go on.
        </ConfirmDialog>
      )}
      {open === 'rotate' && (
        <RotateDialog
          webhook={webhook}
          onClose={close}
          onRotated={(next) => {
            setRotated(next);
            close();
          }}
        />
      )}
      {open === 'delete' && <DeleteDialog webhook={webhook} onClose={close} />}
      {rotated && (
        <OneTimeSecret
          title={`The new secret of ${name}`}
          description={
            rotated.previousSecretUntil
              ? `The old one works until ${formatDateTime(rotated.previousSecretUntil)}, so that you can change the other system meanwhile.`
              : 'The old one does not work any more.'
          }
          values={[{ label: 'Signing secret', value: rotated.secret }]}
          whenLost="If you lose it, rotate the secret again."
          onClose={() => {
            setRotated(null);
          }}
        />
      )}
    </>
  );
}

function About({ webhook }: { webhook: WebhookEndpointView }) {
  const { slug } = useOrg();
  const projects = useProjects(slug);
  const harnesses = useHarnesses(slug);
  const pools = useAccountPools(slug);
  const providers = useProviderProfiles(slug);
  const connectors = useConnectors(slug);
  const { harness, harnessAccountId, harnessAccountPoolId, providerProfileId, connectorIds } = webhook;

  /** A name, or that it is gone once the list is there. */
  const named = (loaded: boolean, name: string | undefined) => name ?? (loaded ? 'Removed' : '…');
  const accounts = harnesses.data?.items.find(({ kind }) => kind === harness)?.accounts;
  const profile = providers.data?.items.find(({ id }) => id === providerProfileId);
  const facts: Fact[] = [
    {
      name: 'Project',
      value: named(
        projects.data !== undefined,
        projects.data?.items.find(({ id }) => id === webhook.projectId)?.name,
      ),
    },
    { name: 'Harness', value: HARNESS_NAMES[harness] },
    ...(harnessAccountId === null
      ? []
      : [
          {
            name: 'Account',
            value: named(accounts !== undefined, accounts?.find(({ id }) => id === harnessAccountId)?.label),
          },
        ]),
    ...(harnessAccountPoolId === null
      ? []
      : [
          {
            name: 'Account pool',
            value: named(
              pools.data !== undefined,
              pools.data?.items.find(({ id }) => id === harnessAccountPoolId)?.name,
            ),
          },
        ]),
    {
      name: 'Compute provider',
      value:
        providerProfileId === null
          ? 'The default one'
          : named(providers.data !== undefined, profile && providerTitle(profile)),
    },
    {
      name: 'Sessions',
      value:
        webhook.conversationKeyPath === null ? (
          MODE_NAMES[webhook.mode]
        ) : (
          <>
            One for every value of{' '}
            <code className="font-mono text-xs wrap-anywhere">{webhook.conversationKeyPath}</code>
          </>
        ),
    },
    {
      name: 'Connectors',
      value:
        connectorIds.length === 0 ? (
          'None'
        ) : (
          <span className="flex flex-wrap gap-1.5">
            {connectorIds.map((id) => (
              <Badge key={id} variant="secondary">
                {named(
                  connectors.data !== undefined,
                  connectors.data?.items.find((connector) => connector.id === id)?.displayName,
                )}
              </Badge>
            ))}
          </span>
        ),
    },
    { name: 'Sessions belong to', value: webhook.owner?.displayName ?? 'A former member' },
    { name: 'Signature', value: SCHEME_NAMES[webhook.signatureScheme] },
    { name: 'Delivery ID in', value: <code className="font-mono text-xs">{webhook.deliveryIdHeader}</code> },
    { name: 'Limit', value: `${webhook.rateLimitPerMinute.toLocaleString('en')} per minute` },
    { name: 'Payload', value: webhook.storePayloadExcerpt ? 'The start is kept' : 'Only a hash is kept' },
  ];
  return <Facts label="What it does" facts={facts} wide />;
}

function RotateDialog({
  webhook: { id, name },
  onClose,
  onRotated,
}: {
  webhook: WebhookEndpointView;
  onClose: () => void;
  onRotated: (webhook: CreatedWebhookEndpoint) => void;
}) {
  const { slug } = useOrg();
  const rotate = useRotateWebhookSecret(slug);
  return (
    <ConfirmDialog
      title={`Rotate the secret of ${name}?`}
      action="Rotate"
      isPending={rotate.isPending}
      error={rotate.error}
      onClose={onClose}
      onConfirm={() => void rotate.run(id, { onSuccess: onRotated })}
    >
      You get a new secret, once. The present one works for another day, so that you can change the other
      system meanwhile. One from an earlier rotation stops at once.
    </ConfirmDialog>
  );
}

function DeleteDialog({
  webhook: { id, name },
  onClose,
}: {
  webhook: WebhookEndpointView;
  onClose: () => void;
}) {
  const { slug } = useOrg();
  const navigate = useNavigate();
  const remove = useRemoveWebhook(slug, id);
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
            void navigate({ to: '/o/$orgSlug/settings/automation/webhooks', params: { orgSlug: slug } });
          },
        });
      }}
    >
      Its address and secret stop working for good, and its deliveries are no longer shown. Sessions that it
      started go on. To stop it for a while, disable it instead.
    </ConfirmDialog>
  );
}
