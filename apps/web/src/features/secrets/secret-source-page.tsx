import { type SecretSourceView, UpdateSecretSource } from '@yoke/contracts';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import {
  Alert,
  Breadcrumb,
  BreadcrumbItem,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Field,
  Input,
  PageHeader,
  RelativeTime,
  LoadingLine,
  toast,
} from '@yoke/ui';
import { LockKeyhole } from 'lucide-react';
import { useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import { useProjects } from '../../api/queries.ts';
import {
  useCheckSecretSource,
  useConfigureSecretSource,
  useRemoveSecretSource,
  useSecretBindings,
  useSecretSource,
  useUpdateSecretSource,
} from '../../api/secrets-queries.ts';
import { formatDuration, sentence } from '../../lib/format.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { EnabledBadge, type Fact, Facts, Fingerprint, LastUsed } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { AwsSignIn } from './aws-sign-in.tsx';
import { BindingDialog } from './binding-dialog.tsx';
import { BindingList } from './binding-list.tsx';
import { IdentitySetup } from './identity-setup.tsx';
import { NetworkSetup } from './network-setup.tsx';
import { SOURCE_NAMES } from './secrets.ts';
import { SourceForm } from './source-form.tsx';
import { sourceValues } from './source-values.ts';

export function SecretSourcePage() {
  useDocumentTitle('Connection');
  const { access } = useOrg();
  if (!access.useSecrets) return <NoPermission need="the member role to manage connections" />;
  return <LoadSource />;
}

function LoadSource() {
  const { sourceId } = useParams({ from: '/o/$orgSlug/settings/secrets/$sourceId' });
  const { slug } = useOrg();
  const source = useSecretSource(slug, sourceId);
  if (hasCode(source.error, 'forbidden')) {
    return <NoPermission need="the admin role to manage this connection" />;
  }
  if (hasCode(source.error, 'not_found') || hasCode(source.error, 'validation_failed')) {
    return (
      <EmptyState
        headingAs="h1"
        icon={LockKeyhole}
        title="Connection not found"
        description="It may have been deleted."
        action={
          <Button asChild variant="outline">
            <Link to="/o/$orgSlug/settings/secrets" params={{ orgSlug: slug }}>
              All connections
            </Link>
          </Button>
        }
      />
    );
  }
  return (
    <Loaded query={source} failure="The connection could not be loaded" headingAs="h1">
      {(data) => <Source source={data} />}
    </Loaded>
  );
}

function Source({ source }: { source: SecretSourceView }) {
  const { slug } = useOrg();
  const update = useUpdateSecretSource(slug, source.id);
  const [replacing, setReplacing] = useState(false);
  const [open, setOpen] = useState<'rename' | 'disable' | 'delete' | null>(null);
  const { name, status } = source;
  const isNetwork = source.config.kind === 'vpn_wireguard';
  const close = () => {
    update.reset();
    setOpen(null);
  };
  const enable = () => {
    update.mutate(
      { status: 'active' },
      {
        onError: (error) => {
          toast({
            variant: 'destructive',
            title: 'The connection was not enabled',
            description: errorMessage(error),
          });
        },
      },
    );
  };
  return (
    <>
      <Breadcrumb className="mb-3">
        <BreadcrumbItem>
          <Link to="/o/$orgSlug/settings/secrets" params={{ orgSlug: slug }}>
            Connections
          </Link>
        </BreadcrumbItem>
        <BreadcrumbItem current>{name}</BreadcrumbItem>
      </Breadcrumb>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3 wrap-anywhere">
            {name}
            <EnabledBadge disabled={status === 'disabled'} />
          </span>
        }
        actions={
          !replacing && (
            <>
              <Button
                variant="outline"
                onClick={() => {
                  setOpen('rename');
                }}
              >
                Rename
              </Button>
              <Button
                variant="outline"
                loading={open === null && update.isPending}
                onClick={() => {
                  if (status === 'active') setOpen('disable');
                  else enable();
                }}
              >
                {status === 'active' ? 'Disable' : 'Enable'}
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
        {status === 'disabled' && (
          <Alert variant="warning" title="This connection is disabled">
            {source.bindings === 0
              ? 'No session gets anything from it.'
              : isNetwork
                ? 'Machines have left it. Turns of sessions that need it fail before the agent starts.'
                : 'Turns of sessions that need it fail before the agent starts.'}
          </Alert>
        )}
        {replacing ? (
          <Replace
            source={source}
            onClose={() => {
              setReplacing(false);
            }}
          />
        ) : (
          <>
            <About
              source={source}
              onReplace={() => {
                setReplacing(true);
              }}
            />
            {source.config.kind === 'aws_sso' && <AwsSignIn source={source} config={source.config} />}
            <IdentitySetup source={source} />
            {source.config.kind === 'vpn_wireguard' && <NetworkSetup source={source} />}
            <GivenTo source={source} />
          </>
        )}
      </div>
      {open === 'rename' && <RenameDialog source={source} onClose={close} />}
      {open === 'disable' && (
        <ConfirmDialog
          title={`Disable ${name}?`}
          action="Disable"
          isPending={update.isPending}
          error={update.error}
          onClose={close}
          onConfirm={() => {
            update.mutate({ status: 'disabled' }, { onSuccess: close });
          }}
        >
          {isNetwork
            ? 'Every machine leaves it now. Turns that need it fail until you enable it again.'
            : 'The next turn of every session that gets something from it fails until you enable it again. To let them go on without it, remove what it gives them instead.'}
        </ConfirmDialog>
      )}
      {open === 'delete' && <DeleteDialog source={source} onClose={close} />}
    </>
  );
}

function settingFacts({ config }: SecretSourceView): Fact[] {
  const code = (text: string) => <code className="font-mono text-xs wrap-anywhere">{text}</code>;
  if (config.kind === 'static') return [];
  if (config.kind === 'vpn_wireguard') {
    return [
      { name: 'Server', value: code(config.endpoint) },
      { name: 'Public key', value: code(config.serverPublicKey) },
      { name: 'Routes', value: code(config.routes.join(', ')) },
      {
        name: 'Machines',
        value: (
          <>
            {String(config.machines)}, from {code(config.firstAddress)}
          </>
        ),
      },
      ...(config.dnsServers.length === 0
        ? []
        : [
            {
              name: 'Names',
              value: (
                <>
                  {code(config.dnsDomains.join(', '))} from {code(config.dnsServers.join(', '))}
                </>
              ),
            },
          ]),
    ];
  }
  if (config.kind === 'vault') {
    return [
      { name: 'Address', value: code(config.address) },
      ...(config.namespace === undefined ? [] : [{ name: 'Namespace', value: code(config.namespace) }]),
      {
        name: 'Reads',
        value:
          config.engine === 'none' ? (
            'Nothing: sessions get a token'
          ) : config.engine === 'kv2' ? (
            <>
              The newest version of {code(config.path ?? '')} in {code(config.mount)}
            </>
          ) : (
            <>New credentials from {code(config.path ?? '')}</>
          ),
      },
      {
        name: 'Signs in with',
        value: {
          token: 'A token that nobody renews',
          approle: `AppRole at ${config.authMount}`,
          jwt: `The identity of this installation, at ${config.authMount}`,
        }[config.auth],
      },
    ];
  }
  if (config.kind === 'aws_sso') {
    const { accountName, accountId, roleName } = config;
    return [
      { name: 'Access portal', value: code(config.startUrl) },
      { name: 'Its region', value: config.ssoRegion },
      {
        name: 'Account',
        value:
          accountId === undefined ? (
            'Not chosen yet'
          ) : (
            <>
              {accountName} {code(accountId)}
            </>
          ),
      },
      { name: 'Permission set', value: roleName === undefined ? 'Not chosen yet' : code(roleName) },
      { name: 'Region', value: config.region },
    ];
  }
  return [
    { name: 'Role', value: code(config.roleArn) },
    { name: 'Region', value: config.region },
    {
      name: 'Signs in with',
      value: config.auth === 'web_identity' ? 'The identity of this installation' : 'An access key',
    },
    ...(config.externalId === undefined ? [] : [{ name: 'External ID', value: code(config.externalId) }]),
    { name: 'Session name', value: code(config.sessionName) },
    { name: 'Keys work for', value: formatDuration(config.durationSeconds) },
  ];
}

function About({ source, onReplace }: { source: SecretSourceView; onReplace: () => void }) {
  const { slug } = useOrg();
  const projects = useProjects(slug);
  const { config, projectId, credential, identity } = source;
  const title = config.kind === 'vpn_wireguard' ? 'Where machines join' : 'Where the values come from';
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{title}</CardTitle>
        <CardDescription>{SOURCE_NAMES[config.kind]}</CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-5">
        <Facts
          label={title}
          facts={[
            ...settingFacts(source),
            {
              name: 'Can be used by',
              value:
                source.scope === 'personal'
                  ? 'Your sessions, and nobody else'
                  : projectId === null
                    ? 'Every project'
                    : (projects.data?.items.find(({ id }) => id === projectId)?.name ??
                      (projects.data ? 'A removed project' : '…')),
            },
            {
              // Of the record that is stored, so for a fixed value it is not the hash of the value.
              name: 'Stored credential',
              value:
                config.kind === 'aws_sso' ? (
                  'The sign-in below'
                ) : identity || (config.kind === 'vpn_wireguard' && !credential) ? (
                  'None is needed'
                ) : (
                  <Fingerprint credential={credential} />
                ),
            },
            { name: 'Last used', value: <LastUsed at={source.lastUsedAt} /> },
          ]}
        />
        <Check source={source} onReplace={onReplace} />
      </CardContent>
    </Card>
  );
}

/** Reads the source once, as a turn would, and drops what it answers. */
function Check({ source, onReplace }: { source: SecretSourceView; onReplace: () => void }) {
  const { slug } = useOrg();
  const check = useCheckSecretSource(slug, source.id);
  const { checkedAt, problem } = source.validation;
  const isStatic = source.config.kind === 'static';
  const isNetwork = source.config.kind === 'vpn_wireguard';
  return (
    <div className="grid grid-cols-1 gap-4">
      {check.isPending ? (
        <LoadingLine>
          {`${isNetwork ? 'Asking the server' : 'Reading the source'}. This can take a moment.`}
        </LoadingLine>
      ) : (
        checkedAt !== null &&
        (problem === null ? (
          <Alert variant="success" title="The connection works">
            {isNetwork
              ? 'The server answered to the key of a machine. Whether the routes lead further shows only from a machine.'
              : 'It was read once, as a turn would do it. The values were dropped.'}
          </Alert>
        ) : (
          <Alert variant="destructive" title="The connection cannot be used">
            <span className="wrap-anywhere">{sentence(problem)}</span>
          </Alert>
        ))
      )}
      {check.isError && (
        <Alert variant="destructive" title="The check did not finish">
          {errorMessage(check.error)}
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          loading={check.isPending}
          onClick={() => {
            check.mutate();
          }}
        >
          {checkedAt === null ? 'Check' : 'Check again'}
        </Button>
        <Button size="sm" variant="outline" onClick={onReplace}>
          {isStatic ? 'Replace value' : 'Replace settings'}
        </Button>
        <span className="text-xs text-muted-foreground">
          {checkedAt === null ? (
            'Not checked yet.'
          ) : (
            <>
              Checked <RelativeTime value={checkedAt} />
            </>
          )}
        </span>
      </div>
    </div>
  );
}

function Replace({ source, onClose }: { source: SecretSourceView; onClose: () => void }) {
  const { slug } = useOrg();
  const configure = useConfigureSecretSource(slug, source.id);
  const isNetwork = source.config.kind === 'vpn_wireguard';
  const isStatic = source.config.kind === 'static';
  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle as="h2">{isStatic ? 'Replace the value' : 'Replace the settings'}</CardTitle>
        <CardDescription>
          {isNetwork
            ? 'Machines that are awake join again with the new settings. Addresses that stay keep their keys. Enter a preshared key again, if there is one.'
            : isStatic
              ? 'Turns that start from now on get the new value. One that runs keeps the old one.'
              : source.config.kind === 'aws_sso'
                ? 'Turns that start from now on use the new settings. For another access portal, somebody has to sign in again.'
                : source.identity
                  ? 'Turns that start from now on use the new settings.'
                  : 'Enter the credential again too: a stored one is never sent to an address or role that was entered after it.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <SourceForm
          initial={sourceValues(source.config)}
          exists
          submitLabel="Replace"
          failure="The connection was not changed"
          error={configure.error}
          isPending={configure.isPending}
          leave={
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
          }
          onSubmit={(input) => {
            void configure.run(input, {
              onSuccess: () => {
                toast({ variant: 'success', title: `${source.name} was changed` });
                onClose();
              },
            });
          }}
        />
      </CardContent>
    </Card>
  );
}

function GivenTo({ source }: { source: SecretSourceView }) {
  const { slug } = useOrg();
  const bindings = useSecretBindings(slug);
  const [adding, setAdding] = useState(false);
  const isNetwork = source.config.kind === 'vpn_wireguard';
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">What sessions get from it</CardTitle>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-4">
        <Loaded query={bindings} failure="What sessions get could not be loaded" headingAs="h3">
          {({ items }) => {
            const own = items.filter((binding) => binding.source.id === source.id);
            return own.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {isNetwork
                  ? 'Nothing yet. Say which sessions join it.'
                  : 'Nothing yet. Say which sessions get it, and under which name.'}
              </p>
            ) : (
              <BindingList label="What sessions get from it" bindings={own} showSource={false} />
            );
          }}
        </Loaded>
        <div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setAdding(true);
            }}
          >
            Give it to sessions
          </Button>
        </div>
      </CardContent>
      {adding && (
        <BindingDialog
          sources={[source]}
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
    </Card>
  );
}

const NAME_LIMIT = UpdateSecretSource.shape.name.unwrap().maxLength ?? undefined;

function RenameDialog({ source, onClose }: { source: SecretSourceView; onClose: () => void }) {
  const { slug } = useOrg();
  const update = useUpdateSecretSource(slug, source.id);
  const [name, setName] = useState(source.name);
  const [empty, setEmpty] = useState(false);
  const problem = empty ? 'Enter a name.' : update.isError ? sentence(errorMessage(update.error)) : undefined;
  return (
    <Dialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename {source.name}</DialogTitle>
          <DialogDescription>Sessions keep what they get from it.</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid grid-cols-1 gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            setEmpty(name.trim() === '');
            if (name.trim() === '' || update.isPending) return;
            update.mutate({ name: name.trim() }, { onSuccess: onClose });
          }}
        >
          <Field label="Name" required error={problem}>
            <Input
              autoComplete="off"
              maxLength={NAME_LIMIT}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setEmpty(false);
                update.reset();
              }}
            />
          </Field>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={update.isPending}>
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeleteDialog({ source, onClose }: { source: SecretSourceView; onClose: () => void }) {
  const { slug } = useOrg();
  const navigate = useNavigate();
  const remove = useRemoveSecretSource(slug, source.id);
  return (
    <ConfirmDialog
      title={`Delete ${source.name}?`}
      action="Delete"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        remove.mutate(undefined, {
          onSuccess: () => {
            toast({ variant: 'success', title: `${source.name} was deleted` });
            void navigate({ to: '/o/$orgSlug/settings/secrets', params: { orgSlug: slug } });
          },
        });
      }}
    >
      Its credential is deleted, and sessions get nothing from it from their next turn on. This cannot be
      undone.
    </ConfirmDialog>
  );
}
