import type { SecretSourceView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  PageHeader,
  RelativeTime,
} from '@yoke/ui';
import { LockKeyhole, Plus } from 'lucide-react';
import { useState } from 'react';
import { useProjects } from '../../api/queries.ts';
import { useSecretBindings, useSecretSources } from '../../api/secrets-queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { EnabledBadge, type Fact, Facts } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { BindingDialog } from './binding-dialog.tsx';
import { BindingList } from './binding-list.tsx';
import { EXPOSURE, SOURCE_NAMES, sourcePlace } from './secrets.ts';

export function SecretsPage() {
  useDocumentTitle('Connections');
  const { access } = useOrg();
  if (!access.useSecrets) return <NoPermission need="the member role to see what sessions get" />;
  return access.manageSecrets ? <ManageSecrets /> : <MySecrets />;
}

function ManageSecrets() {
  const { slug } = useOrg();
  const sources = useSecretSources(slug);
  const add = (
    <Button asChild>
      <Link to="/o/$orgSlug/settings/secrets/new" params={{ orgSlug: slug }}>
        <Plus aria-hidden />
        Add connection
      </Link>
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Connections"
        description="What sessions can reach without anybody pasting a key: AWS, Vault, and values that are kept here."
        actions={add}
      />
      <Loaded query={sources} failure="The connections could not be loaded">
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState
              headingAs="h2"
              icon={LockKeyhole}
              title="No connection yet"
              description="Add one, and agents can deploy, query a database or call an API without anybody pasting a key into the chat."
              action={add}
            />
          ) : (
            <div className="grid grid-cols-1 gap-6">
              <Alert title="Sessions can read what you give them">{EXPOSURE}</Alert>
              <Given sources={items} />
              <section aria-labelledby="sources" className="grid grid-cols-1 gap-4">
                <h2 id="sources" className="text-base font-semibold">
                  Connections
                </h2>
                <ul aria-label="Connections" className="grid gap-4">
                  {items.map((source) => (
                    <SourceRow key={source.id} source={source} />
                  ))}
                </ul>
              </section>
            </div>
          )
        }
      </Loaded>
    </>
  );
}

function Given({ sources }: { sources: SecretSourceView[] }) {
  const { slug } = useOrg();
  const bindings = useSecretBindings(slug);
  const [adding, setAdding] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">What sessions get</CardTitle>
        <CardDescription>
          If two set the same variable, the one that a session chose wins, then the one of its project.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-4">
        <Loaded query={bindings} failure="What sessions get could not be loaded" headingAs="h3">
          {({ items }) =>
            items.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nothing yet. A source alone gives no session anything.
              </p>
            ) : (
              <BindingList label="What sessions get" bindings={items} manage />
            )
          }
        </Loaded>
        <div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setAdding(true);
            }}
          >
            Give sessions a secret
          </Button>
        </div>
      </CardContent>
      {adding && (
        <BindingDialog
          sources={sources}
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
    </Card>
  );
}

function CheckBadge({ validation }: Pick<SecretSourceView, 'validation'>) {
  if (validation.checkedAt === null) return <Badge variant="outline">Not checked</Badge>;
  return validation.problem === null ? (
    <Badge variant="success">Works</Badge>
  ) : (
    <Badge variant="destructive">Check failed</Badge>
  );
}

function SourceRow({ source }: { source: SecretSourceView }) {
  const { slug } = useOrg();
  const projects = useProjects(slug);
  const { id, name, config, projectId, status, validation, bindings } = source;
  const place = sourcePlace(source);
  const facts: Fact[] = [
    ...(place === null
      ? []
      : [{ name: 'Reads', value: <code className="font-mono text-xs wrap-anywhere">{place}</code> }]),
    {
      name: 'For',
      value:
        projectId === null
          ? 'Every project'
          : (projects.data?.items.find((project) => project.id === projectId)?.name ?? '…'),
    },
    {
      name: 'Given to sessions',
      value: bindings === 0 ? 'Not yet' : bindings === 1 ? 'In one way' : `In ${String(bindings)} ways`,
    },
    ...(validation.checkedAt === null
      ? []
      : [{ name: 'Checked', value: <RelativeTime value={validation.checkedAt} /> }]),
  ];
  return (
    <li>
      <Card className="relative transition-colors hover:bg-muted/50">
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h3 className="min-w-0 text-base font-semibold">
              <Link
                to="/o/$orgSlug/settings/secrets/$sourceId"
                params={{ orgSlug: slug, sourceId: id }}
                // The whole card is the target; the link itself stays the only control in it.
                className="rounded-sm wrap-anywhere after:absolute after:inset-0"
              >
                {name}
              </Link>
            </h3>
            <span className="flex flex-wrap gap-2 sm:ml-auto">
              <Badge variant="outline">{SOURCE_NAMES[config.kind]}</Badge>
              <CheckBadge validation={validation} />
              <EnabledBadge disabled={status === 'disabled'} />
            </span>
          </div>
          <Facts label={`About ${name}`} facts={facts} />
        </CardContent>
      </Card>
    </li>
  );
}

/** For members: what their sessions get, without anything that they could change here. */
function MySecrets() {
  const { slug } = useOrg();
  const bindings = useSecretBindings(slug);
  return (
    <>
      <PageHeader
        title="Connections"
        description="What your sessions get as environment variables. Administrators decide about it."
      />
      <Loaded query={bindings} failure="What sessions get could not be loaded">
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState
              headingAs="h2"
              icon={LockKeyhole}
              title="Sessions get no secrets yet"
              description="An administrator can give them values such as deploy tokens or database passwords, so that nobody pastes them into the chat."
            />
          ) : (
            <div className="grid grid-cols-1 gap-6">
              <Alert title="Your sessions can read these values">{EXPOSURE}</Alert>
              <Card>
                <CardHeader>
                  <CardTitle as="h2">What sessions get</CardTitle>
                  <CardDescription>
                    You choose the optional ones when you start a session, or under “Connections” in its
                    header.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <BindingList label="What sessions get" bindings={items} manage={false} />
                </CardContent>
              </Card>
            </div>
          )
        }
      </Loaded>
    </>
  );
}
