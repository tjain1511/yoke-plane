import type { ConnectorDetail, ConnectorPlugin } from '@yoke/contracts';
import { Link, Navigate, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  type Fact,
  Facts,
  PageHeader,
  Panel,
  Section,
  toast,
} from '@yoke/ui';
import { Plug } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import { useConnector, useRemoveConnector, useUpdateConnector } from '../../api/queries.ts';
import { signInResult } from '../../lib/connector-sign-in.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { EndingActions } from '../settings/ending-actions.tsx';
import { EnabledBadge } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { CredentialCard } from './connector-credential.tsx';
import { SignInCard, SignInNotice } from './connector-sign-in.tsx';
import { connectionFacts } from './connector-status.tsx';
import { ToolsCard } from './connector-tools.tsx';
import { SCOPE_NAMES } from './connectors.ts';
import { HarnessSignInCard } from './harness-sign-in.tsx';
import { ClientCard } from './oauth-client.tsx';
import { RenameConnectorDialog } from './rename-connector.tsx';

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
    connector.harnesses
      ? { name: 'The harness calls it', value: code(name) }
      : { name: 'Tools are called', value: code(`${name}__…`) },
  ];
}

function Connector({ connector }: { connector: ConnectorDetail }) {
  const { slug } = useOrg();
  const update = useUpdateConnector(slug, connector.id);
  const [open, setOpen] = useState<'rename' | 'disable' | 'delete' | null>(null);
  const { displayName, scope, status, manageable, auth, plugin, harnesses } = connector;
  const disabled = status === 'disabled';
  const close = () => {
    setOpen(null);
  };
  return (
    <>
      <PageHeader
        title={displayName}
        status={
          <>
            <Badge variant="outline">{SCOPE_NAMES[scope]}</Badge>
            <EnabledBadge disabled={disabled} />
          </>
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
            <Button
              variant="outline"
              onClick={() => {
                setOpen('rename');
              }}
            >
              Rename
            </Button>
          )
        }
        action={
          manageable &&
          disabled && (
            <Button
              loading={update.isPending && update.variables.status === 'active'}
              onClick={() => {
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
              Enable
            </Button>
          )
        }
      />
      <div className="grid grid-cols-1 gap-8">
        {disabled && (
          <Alert title="Every call is refused while this connector is disabled">
            Sessions keep it, and can use it again as soon as it is enabled.
          </Alert>
        )}
        <Section title="Connection">
          <Panel>
            <Facts label="Connection" facts={aboutFacts(connector, slug)} />
          </Panel>
        </Section>
        {harnesses ? (
          <HarnessSignInCard connector={connector} />
        ) : auth === 'oauth' ? (
          <SignInCard connector={connector} />
        ) : (
          <CredentialCard connector={connector} />
        )}
        {auth === 'oauth' && manageable && <ClientCard connector={connector} />}
        <ToolsCard connector={connector} />
        {plugin && <OfPlugin plugin={plugin} manageable={manageable} />}
        {manageable && !plugin && (
          <EndingActions
            what="this connector"
            disable={
              !disabled && {
                description:
                  'Sessions lose its tools until it is enabled again. Credentials and rules are kept.',
                onClick: () => {
                  setOpen('disable');
                },
              }
            }
            remove={{
              description: 'Its rules and everybody’s credentials for it are deleted for good.',
              onClick: () => {
                setOpen('delete');
              },
            }}
          />
        )}
      </div>
      {open === 'rename' && <RenameConnectorDialog connector={connector} onClose={close} />}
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
          Running sessions that use it lose it {lostWhen(connector)}, and new sessions cannot choose it.
          Credentials and rules are kept. You can enable it again at any time.
        </ConfirmDialog>
      )}
      {open === 'delete' && <DeleteDialog connector={connector} onClose={close} />}
    </>
  );
}

/** Why it has no button to turn it off or delete it, and what to do instead. */
function OfPlugin({ plugin, manageable }: { plugin: ConnectorPlugin; manageable: boolean }) {
  const { slug: orgSlug } = useOrg();
  const { id: pluginId, name, server } = plugin;
  return (
    <Alert
      title={`Required by the plugin ${name}`}
      action={
        <Button asChild size="sm" variant="outline">
          <Link to="/o/$orgSlug/settings/plugins/$pluginId" params={{ orgSlug, pluginId }}>
            Open the plugin
          </Link>
        </Button>
      }
    >
      <div className="grid justify-items-start gap-2">
        <p>
          The plugin does not work without this connector, so it cannot be disabled, deleted or denied as a
          whole. Disable or delete the plugin instead. Single tools can be denied above.
        </p>
        {manageable && (
          <Link
            to="/o/$orgSlug/settings/connectors/new"
            params={{ orgSlug }}
            search={{ plugin: pluginId, server }}
            className="touch-target relative rounded-sm underline underline-offset-4"
          >
            Set up its sign-in in another way
          </Link>
        )}
      </div>
    </Alert>
  );
}

/** The gateway asks for every call. The harness is told when a message starts a turn. */
const lostWhen = ({ harnesses }: ConnectorDetail) =>
  harnesses ? 'with their next message' : 'on their next call';

function DeleteDialog({ connector, onClose }: { connector: ConnectorDetail; onClose: () => void }) {
  const { id, displayName } = connector;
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
      Running sessions that use it lose it {lostWhen(connector)}. Everybody’s credentials for it and all its
      rules are deleted for good. To stop it for a while, disable it instead.
    </ConfirmDialog>
  );
}
