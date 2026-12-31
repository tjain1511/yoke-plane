import {
  hasPlaceholder,
  type PluginDifference,
  type PluginRemoteServer,
  type PluginUpdate,
  type PluginView,
} from '@yoke/contracts';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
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
  CodeBlock,
  CollapsibleCard,
  EmptyState,
  Field,
  LoadingLine,
  PageHeader,
  RelativeTime,
  Skeleton,
  Switch,
  toast,
} from '@yoke/ui';
import { Blocks, RotateCw } from 'lucide-react';
import { useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import {
  useLookAtPlugin,
  usePlugin,
  usePluginFile,
  usePlugins,
  usePluginVersions,
  useRefreshPlugin,
  useRemovePlugin,
  useUpdatePlugin,
} from '../../api/plugins-queries.ts';
import { useConnectors } from '../../api/queries.ts';
import { sentence } from '../../lib/format.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { connectorProblem } from '../connectors/connectors.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { EnabledBadge, Facts } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { reasonOf } from '../skills/skill-problems.ts';
import { originText, SCOPE_NAMES, sizeText } from '../skills/skills.ts';
import { Acknowledge, PluginContentsView } from './plugin-contents.tsx';

export function PluginPage() {
  useDocumentTitle('Plugin');
  const { slug, access } = useOrg();
  if (!access.usePlugins) return <NoPermission need="the member role to use plugins" />;
  return <FindPlugin org={slug} />;
}

function FindPlugin({ org }: { org: string }) {
  const { pluginId } = useParams({ from: '/o/$orgSlug/settings/plugins/$pluginId' });
  const plugin = usePlugin(org, pluginId);
  if (hasCode(plugin.error, 'not_found') || hasCode(plugin.error, 'validation_failed')) {
    return (
      <EmptyState
        headingAs="h1"
        icon={Blocks}
        title="Plugin not found"
        description="It may have been deleted, or it belongs to someone else."
        action={
          <Button asChild variant="outline">
            <Link to="/o/$orgSlug/settings/plugins" params={{ orgSlug: org }}>
              All plugins
            </Link>
          </Button>
        }
      />
    );
  }
  return (
    <Loaded query={plugin} failure="The plugin could not be loaded" headingAs="h1">
      {(data) => <Plugin plugin={data} />}
    </Loaded>
  );
}

const WHO: Record<PluginView['scope'], string> = {
  organization: 'Every member can use this plugin.',
  project: 'Every member can use this plugin in sessions of its project.',
  personal: 'Only you can use this plugin.',
};

function Plugin({ plugin }: { plugin: PluginView }) {
  const { slug } = useOrg();
  const update = useUpdatePlugin(slug, plugin.id);
  const harnesses = usePlugins(slug).data?.harnesses;
  const [open, setOpen] = useState<'disable' | 'delete' | null>(null);
  const { name, scope, status, manageable, onByDefault, contents } = plugin;
  const disabled = status === 'disabled';
  const close = () => {
    setOpen(null);
  };
  const failed = (title: string) => (error: unknown) => {
    toast({ variant: 'destructive', title, description: errorMessage(error) });
  };
  return (
    <>
      <Breadcrumb className="mb-3">
        <BreadcrumbItem>
          <Link to="/o/$orgSlug/settings/plugins" params={{ orgSlug: slug }}>
            Plugins
          </Link>
        </BreadcrumbItem>
        <BreadcrumbItem current>{name}</BreadcrumbItem>
      </Breadcrumb>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3 wrap-anywhere">
            {name}
            <Badge variant="outline">{SCOPE_NAMES[scope]}</Badge>
            <EnabledBadge disabled={disabled} />
          </span>
        }
        description={`${WHO[scope]}${manageable ? '' : ' Administrators manage it.'}`}
        actions={
          manageable && (
            <>
              <Button
                variant="outline"
                loading={update.isPending && update.variables.status === 'active'}
                onClick={() => {
                  if (disabled)
                    update.mutate({ status: 'active' }, { onError: failed('The plugin was not enabled') });
                  else setOpen('disable');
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
          <Alert title="No session gets this plugin while it is disabled">
            Sessions keep it, and have it again as soon as it is enabled.
          </Alert>
        )}
        <Card>
          <CardHeader>
            <CardTitle as="h2">About</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <About plugin={plugin} />
            {manageable && (
              <Field
                layout="inline"
                label="On by default"
                hint="New sessions have it, unless their owner takes it out."
              >
                <Switch
                  checked={onByDefault}
                  onCheckedChange={(checked) => {
                    update.mutate(
                      { onByDefault: checked },
                      { onError: failed('The plugin was not changed') },
                    );
                  }}
                />
              </Field>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle as="h2">What it has</CardTitle>
          </CardHeader>
          <CardContent className="min-w-0">
            <PluginContentsView
              contents={contents}
              harnesses={harnesses}
              script={(path) => <FileView plugin={plugin} path={path} />}
              remote={(server) => <ServerConnector plugin={plugin} server={server} />}
            />
          </CardContent>
        </Card>
        <VersionsCard plugin={plugin} />
      </div>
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
          Sessions that have it lose it from their next turn on, and new sessions cannot choose it. You can
          enable it again at any time.
        </ConfirmDialog>
      )}
      {open === 'delete' && <DeleteDialog plugin={plugin} onClose={close} />}
    </>
  );
}

function About({ plugin }: { plugin: PluginView }) {
  const { slug } = useOrg();
  const look = useLookAtPlugin(slug, plugin.id);
  const { origin, version, contents, updatedAt, manageable, fileCount, bytes } = plugin;
  const fromGit = origin.kind === 'git';
  return (
    <>
      <Facts
        label="About"
        facts={[
          ...(contents.description === '' ? [] : [{ name: 'Description', value: contents.description }]),
          {
            name: 'Source',
            value: fromGit ? (
              <a
                href={origin.url}
                target="_blank"
                rel="noreferrer noopener"
                className="rounded-sm underline underline-offset-4"
              >
                {originText(origin)}
              </a>
            ) : (
              originText(origin)
            ),
          },
          {
            name: 'Version',
            value: (
              <>
                {version}, <RelativeTime value={updatedAt} />
                {contents.version !== null && `. Its author calls it ${contents.version}`}
              </>
            ),
          },
          { name: 'Size', value: `${String(fileCount)} files, ${sizeText(bytes)}` },
        ]}
      />
      {fromGit && manageable && (
        <div className="grid justify-items-start gap-3">
          <Button
            size="sm"
            variant="outline"
            loading={look.isPending}
            onClick={() => {
              look.mutate(undefined, {
                onSuccess: ({ changed }) => {
                  if (!changed) toast({ variant: 'success', title: 'The repository has nothing newer' });
                },
              });
            }}
          >
            {!look.isPending && <RotateCw aria-hidden />}
            Read the repository again
          </Button>
          {look.isError && (
            <Alert variant="destructive" title="The repository was not read">
              {reasonOf(look.error)}
            </Alert>
          )}
          {look.data?.changed && (
            <Update key={look.submittedAt} plugin={plugin} update={look.data} onDone={look.reset} />
          )}
        </div>
      )}
    </>
  );
}

/** The connector for a server with an address, or the way to one. */
function ServerConnector({ plugin, server }: { plugin: PluginView; server: PluginRemoteServer }) {
  const { slug, access } = useOrg();
  const connectors = useConnectors(slug, { enabled: access.useConnectors });
  const text = (value: string) => <span className="text-xs text-muted-foreground">{value}</span>;
  if (hasPlaceholder(server)) {
    return text('Its address has a value of the machine in it. Add a connector of its own instead.');
  }
  if (!access.useConnectors) return null;
  if (connectors.isPending) return <Skeleton className="w-24" />;
  // Whether there is one is not known, so none is offered.
  if (!connectors.data) return text('The connectors could not be loaded.');
  const connector = connectors.data.items.find(
    (one) => one.plugin?.id === plugin.id && one.plugin.server === server.name,
  );
  if (connector) {
    const problem = connectorProblem(connector);
    return (
      <span className="flex flex-wrap items-center gap-2">
        <Badge variant={problem === null ? 'success' : 'warning'}>
          {problem === null ? 'Connected' : sentence(problem)}
        </Badge>
        <Button asChild size="sm" variant="outline">
          <Link
            to="/o/$orgSlug/settings/connectors/$connectorId"
            params={{ orgSlug: slug, connectorId: connector.id }}
            aria-label={`Open the connector for ${server.name}`}
          >
            Open connector
          </Link>
        </Button>
      </span>
    );
  }
  if (plugin.scope !== 'personal' && !access.manageSharedConnectors) {
    return text('An administrator can add a connector for it.');
  }
  return (
    <span className="grid gap-1 justify-items-start">
      <Button asChild size="sm" variant="outline">
        <Link
          to="/o/$orgSlug/settings/connectors/new"
          params={{ orgSlug: slug }}
          search={{ plugin: plugin.id, server: server.name }}
          aria-label={`Add a connector for ${server.name}`}
        >
          Add connector
        </Link>
      </Button>
      {plugin.scope === 'project' && text('It is one of the organization, not only of the project.')}
    </span>
  );
}

const CHANGES = [
  ['hooks', 'Hooks'],
  ['servers', 'MCP servers'],
  ['remoteServers', 'MCP servers with an address'],
  ['scripts', 'Files that can be run'],
  ['parts', 'Skills, commands and subagents'],
] as const;

/** What is newer in the repository. Nothing of it is used before somebody says so. */
function Update({
  plugin,
  update,
  onDone,
}: {
  plugin: PluginView;
  update: PluginUpdate;
  onDone: () => void;
}) {
  const { slug } = useOrg();
  const refresh = useRefreshPlugin(slug, plugin.id);
  const [seen, setSeen] = useState(false);
  const { runs } = update.contents;
  const asks = runs !== null && runs !== plugin.contents.runs;
  const changes = CHANGES.filter(([key]) => Object.values(update[key]).some((names) => names.length > 0));
  return (
    <section
      aria-label="What is newer"
      className="arrive grid w-full min-w-0 gap-4 rounded-lg border border-border p-4 text-sm"
    >
      <p className="font-medium">The repository has something newer, at {update.commit.slice(0, 7)}</p>
      {changes.length === 0 ? (
        <p>Only texts and files changed that nothing runs.</p>
      ) : (
        changes.map(([key, title]) => <Difference key={key} title={title} difference={update[key]} />)
      )}
      {update.remoteServers.removed.length > 0 && (
        <p>
          A connector for a server that is gone or has moved is deleted with the update, and so are
          everybody&apos;s credentials for it.
        </p>
      )}
      {asks && <Acknowledge checked={seen} shared={plugin.scope !== 'personal'} onChange={setSeen} />}
      {refresh.isError && (
        <Alert variant="destructive" title="The plugin was not updated">
          {reasonOf(refresh.error)}
        </Alert>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="outline" onClick={onDone}>
          Not now
        </Button>
        <Button
          size="sm"
          loading={refresh.isPending}
          disabled={asks && !seen}
          onClick={() => {
            refresh.mutate(
              { commit: update.commit, ...(runs !== null && asks && { acknowledge: runs }) },
              {
                onSuccess: ({ version }) => {
                  toast({ variant: 'success', title: `Sessions now get version ${String(version)}` });
                  onDone();
                },
              },
            );
          }}
        >
          Use the newer one
        </Button>
      </div>
    </section>
  );
}

const Difference = ({ title, difference }: { title: string; difference: PluginDifference }) => (
  <div className="grid min-w-0 gap-1">
    <p className="font-medium">{title}</p>
    <ul aria-label={title} className="grid min-w-0 gap-1">
      {(['added', 'changed', 'removed'] as const).flatMap((kind) =>
        difference[kind].map((name) => (
          <li key={`${kind} ${name}`} className="flex min-w-0 items-start gap-2">
            <Badge
              variant={kind === 'added' ? 'success' : kind === 'removed' ? 'outline' : 'warning'}
              className="shrink-0 capitalize"
            >
              {kind}
            </Badge>
            <code className="min-w-0 pt-0.5 font-mono text-xs wrap-anywhere">{name}</code>
          </li>
        )),
      )}
    </ul>
  </div>
);

const FileView = ({ plugin, path }: { plugin: PluginView; path: string }) => (
  <CollapsibleCard summary={<span className="min-w-0 truncate font-mono text-xs">{path}</span>}>
    <FileText plugin={plugin} path={path} />
  </CollapsibleCard>
);

/** Read only once somebody opens it. */
function FileText({ plugin, path }: { plugin: PluginView; path: string }) {
  const { slug } = useOrg();
  const file = usePluginFile(slug, plugin, path);
  if (file.isPending) return <LoadingLine>Reading the file</LoadingLine>;
  if (!file.data) {
    return (
      <Alert variant="destructive" title="The file was not read">
        {errorMessage(file.error)}
      </Alert>
    );
  }
  const { text, truncated } = file.data;
  return (
    <div className="grid gap-2">
      {text === null ? (
        <p className="text-muted-foreground">This file is not a text.</p>
      ) : (
        <CodeBlock title={path} code={text} className="max-h-96" />
      )}
      {truncated && <p className="text-xs text-muted-foreground">Only its beginning is shown.</p>}
    </div>
  );
}

function VersionsCard({ plugin }: { plugin: PluginView }) {
  const { slug } = useOrg();
  const versions = usePluginVersions(slug, plugin.id);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Versions</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <p className="text-sm text-muted-foreground">Sessions use the newest one from their next turn on.</p>
        <Loaded query={versions} failure="The versions could not be loaded" headingAs="h3">
          {({ items }) => (
            <ul aria-label="Versions" className="grid gap-3">
              {items.map(({ version, origin, fileCount, bytes, createdBy, createdAt }) => (
                <li key={version} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="font-medium">Version {version}</span>
                  {version === plugin.version && <Badge variant="success">In use</Badge>}
                  <span className="min-w-0 flex-1 text-xs text-muted-foreground wrap-anywhere">
                    {originText(origin)}, {fileCount} files, {sizeText(bytes)}
                    {createdBy && `, by ${createdBy.displayName}`}, <RelativeTime value={createdAt} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Loaded>
      </CardContent>
    </Card>
  );
}

function DeleteDialog({
  plugin: { id, name, contents },
  onClose,
}: {
  plugin: PluginView;
  onClose: () => void;
}) {
  const { slug } = useOrg();
  const navigate = useNavigate();
  const remove = useRemovePlugin(slug, id);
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
            void navigate({ to: '/o/$orgSlug/settings/plugins', params: { orgSlug: slug } });
          },
        });
      }}
    >
      Sessions that have it lose it from their next turn on. All its versions are deleted for good
      {contents.remoteServers.length > 0 && ', with its connectors and everybody’s credentials for them'}. To
      stop it for a while, disable it instead.
    </ConfirmDialog>
  );
}
