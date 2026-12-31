import type { ConnectorDetail } from '@yoke/contracts';
import { Link, Navigate, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import {
  Alert,
  Badge,
  Breadcrumb,
  BreadcrumbItem,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  PageHeader,
  toast,
} from '@yoke/ui';
import { Plug } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import { useConnector, useRemoveConnector, useUpdateConnector } from '../../api/queries.ts';
import { signInResult } from '../../lib/connector-sign-in.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { EnabledBadge, type Fact, Facts } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { CredentialCard } from './connector-credential.tsx';
import { SignInCard, SignInNotice } from './connector-sign-in.tsx';
import { connectionFacts } from './connector-status.tsx';
import { ToolsCard } from './connector-tools.tsx';
import { SCOPE_NAMES } from './connectors.ts';
import { ClientCard } from './oauth-client.tsx';

export function ConnectorPage() {
  useDocumentTitle('Connector');
  const { access } = useOrg();
  if (!access.useConnectors) return <NoPermission need="the member role to use connectors" />;
  return <LoadConnector />;
}

const ROUTE = '/o/$orgSlug/settings/connectors/$connectorId';

/** How a sign-in ended that the browser just came back from. It leaves the address, so it is shown once. */
function useSignInResult() {
  const { slug: orgSlug } = useOrg();
  const { connectorId } = useParams({ from: ROUTE });
  const search = useSearch({ from: ROUTE });
  const navigate = useNavigate();
  const arrived = signInResult(search);
  const [result, setResult] = useState(arrived);
  if (arrived && (arrived.signIn !== result?.signIn || arrived.reason !== result.reason)) setResult(arrived);
  const isNew = arrived !== null;
  useEffect(() => {
    if (isNew) void navigate({ to: ROUTE, params: { orgSlug, connectorId }, search: {}, replace: true });
  }, [isNew, navigate, orgSlug, connectorId]);
  return result;
}

function LoadConnector() {
  const { connectorId } = useParams({ from: ROUTE });
  const { slug } = useOrg();
  const connector = useConnector(slug, connectorId);
  const arrived = useSignInResult();
  // After signing out again, or when only the address says so, it is not true.
  const result = arrived?.signIn === 'success' && connector.data?.needsCredential ? null : arrived;
  return (
    <>
      {result && <SignInNotice result={result} className="mb-6 rounded-lg outline-none" />}
      <FindConnector cameFromSignIn={result?.signIn === 'success'} />
    </>
  );
}

function FindConnector({ cameFromSignIn }: { cameFromSignIn: boolean }) {
  const { connectorId } = useParams({ from: ROUTE });
  const { slug } = useOrg();
  const connector = useConnector(slug, connectorId);
  if (hasCode(connector.error, 'not_found') || hasCode(connector.error, 'validation_failed')) {
    return (
      <EmptyState
        headingAs="h1"
        icon={Plug}
        title="Connector not found"
        description="It may have been deleted, or it belongs to someone else."
        action={
          <Button asChild variant="outline">
            <Link to="/o/$orgSlug/settings/connectors" params={{ orgSlug: slug }}>
              All connectors
            </Link>
          </Button>
        }
      />
    );
  }
  return (
    <Loaded query={connector} failure="The connector could not be loaded" headingAs="h1">
      {(data) =>
        // Somebody was in the middle of the setup, which has one step left.
        cameFromSignIn && data.manageable && data.discovery.refreshedAt === null && !data.needsCredential ? (
          <Navigate
            replace
            to="/o/$orgSlug/settings/connectors/new"
            params={{ orgSlug: slug }}
            search={{ connector: data.id }}
          />
        ) : (
          <Connector connector={data} />
        )
      }
    </Loaded>
  );
}

const code = (text: string) => <code className="font-mono text-xs wrap-anywhere">{text}</code>;

function aboutFacts(connector: ConnectorDetail, slug: string): Fact[] {
  const { plugin, url, command, args, environment, headerName, credentialVariable, name } = connector;
  return [
    ...(plugin
      ? [
          {
            name: 'Plugin',
            value: (
              <>
                <Link
                  to="/o/$orgSlug/settings/plugins/$pluginId"
                  params={{ orgSlug: slug, pluginId: plugin.id }}
                  className="rounded-sm underline underline-offset-4"
                >
                  {plugin.name}
                </Link>
                , its server {code(plugin.server)}
              </>
            ),
          },
        ]
      : []),
    ...connectionFacts(connector),
    ...(url === null ? [] : [{ name: 'Address', value: code(url) }]),
    ...(command === null ? [] : [{ name: 'Command', value: code([command, ...args].join(' ')) }]),
    ...(environment.length === 0 ? [] : [{ name: 'Variables', value: code(environment.join(', ')) }]),
    ...(headerName === null ? [] : [{ name: 'Header', value: code(headerName) }]),
    ...(credentialVariable === null
      ? []
      : [{ name: 'Variable with the credential', value: code(credentialVariable) }]),
    { name: 'Tools are called', value: code(`${name}__…`) },
  ];
}

function Connector({ connector }: { connector: ConnectorDetail }) {
  const { slug } = useOrg();
  const update = useUpdateConnector(slug, connector.id);
  const [open, setOpen] = useState<'disable' | 'delete' | null>(null);
  const { displayName, scope, status, manageable, auth, plugin } = connector;
  const disabled = status === 'disabled';
  const close = () => {
    setOpen(null);
  };
  return (
    <>
      <Breadcrumb className="mb-3">
        <BreadcrumbItem>
          <Link to="/o/$orgSlug/settings/connectors" params={{ orgSlug: slug }}>
            Connectors
          </Link>
        </BreadcrumbItem>
        <BreadcrumbItem current>{displayName}</BreadcrumbItem>
      </Breadcrumb>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3 wrap-anywhere">
            {displayName}
            <Badge variant="outline">{SCOPE_NAMES[scope]}</Badge>
            <EnabledBadge disabled={disabled} />
          </span>
        }
        description={
          (plugin
            ? `Sessions have this connector while they have the plugin ${plugin.name}.`
            : scope === 'personal'
              ? 'Only you can use this connector.'
              : 'Every member can use this connector.') + (manageable ? '' : ' Administrators manage it.')
        }
        actions={
          manageable && (
            <>
              <Button
                variant="outline"
                loading={update.isPending && update.variables.status === 'active'}
                onClick={() => {
                  if (!disabled) {
                    setOpen('disable');
                    return;
                  }
                  update.mutate(
                    { status: 'active' },
                    {
                      onError: (error) => {
                        toast({
                          variant: 'destructive',
                          title: 'The connector was not enabled',
                          description: errorMessage(error),
                        });
                      },
                    },
                  );
                }}
              >
                {disabled ? 'Enable' : 'Disable'}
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
      <div className="grid grid-cols-1 gap-6">
        {disabled && (
          <Alert title="Every call is refused while this connector is disabled">
            Sessions keep it, and can use it again as soon as it is enabled.
          </Alert>
        )}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle as="h2">Connection</CardTitle>
            </CardHeader>
            <CardContent>
              <Facts label="Connection" facts={aboutFacts(connector, slug)} />
            </CardContent>
          </Card>
          {auth === 'oauth' ? <SignInCard connector={connector} /> : <CredentialCard connector={connector} />}
        </div>
        {auth === 'oauth' && manageable && <ClientCard connector={connector} />}
        <ToolsCard connector={connector} />
      </div>
      {open === 'disable' && (
        <ConfirmDialog
          title={`Disable ${displayName}?`}
          action="Disable"
          isPending={update.isPending}
          error={update.error}
          onClose={close}
          onConfirm={() => {
            update.mutate({ status: 'disabled' }, { onSuccess: close });
          }}
        >
          Running sessions that use it lose it on their next call, and new sessions cannot choose it.
          Credentials and rules are kept. You can enable it again at any time.
        </ConfirmDialog>
      )}
      {open === 'delete' && <DeleteDialog connector={connector} onClose={close} />}
    </>
  );
}

function DeleteDialog({
  connector: { id, displayName },
  onClose,
}: {
  connector: ConnectorDetail;
  onClose: () => void;
}) {
  const { slug } = useOrg();
  const navigate = useNavigate();
  const remove = useRemoveConnector(slug, id);
  return (
    <ConfirmDialog
      title={`Delete ${displayName}?`}
      action="Delete"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        remove.mutate(undefined, {
          onSuccess: () => {
            toast({ variant: 'success', title: `${displayName} was deleted` });
            void navigate({ to: '/o/$orgSlug/settings/connectors', params: { orgSlug: slug } });
          },
        });
      }}
    >
      Running sessions that use it lose it on their next call. Everybody’s credentials for it and all its
      rules are deleted for good. To stop it for a while, disable it instead.
    </ConfirmDialog>
  );
}
