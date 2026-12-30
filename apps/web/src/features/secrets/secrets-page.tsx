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
import { awaitsSignIn, EXPOSURE, SOURCE_NAMES, sourcePlace } from './secrets.ts';

export function SecretsPage() {
  useDocumentTitle('Connections');
  const { access } = useOrg();
  if (!access.useSecrets) return <NoPermission need="the member role to see what sessions get" />;
  return <Connections />;
}

/** Administrators see those of the organization too, members only their own. */
function Connections() {
  const { slug, access } = useOrg();
  const sources = useSecretSources(slug);
  const bindings = useSecretBindings(slug);
  const title = access.manageSecrets ? 'Connections' : 'Your connections';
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
          items.length === 0 && bindings.data?.items.length === 0 ? (
            <EmptyState
              headingAs="h2"
              icon={LockKeyhole}
              title="No connection yet"
              description={
                access.manageSecrets
                  ? 'Add one, and agents can deploy, query a database or call an API without anybody pasting a key into the chat.'
                  : 'Add one of your own, and your sessions can use it without a key in the chat. Administrators can add some for everybody.'
              }
              action={add}
            />
          ) : (
            <div className="grid grid-cols-1 gap-6">
              <Alert title="Sessions can read what you give them">{EXPOSURE}</Alert>
              <Given sources={items} />
              <section aria-labelledby="sources" className="grid grid-cols-1 gap-4">
                <h2 id="sources" className="text-base font-semibold">
                  {title}
                </h2>
                {items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {access.manageSecrets
                      ? 'None yet.'
                      : 'You have none of your own. Nobody else sees or gets what you add here.'}
                  </p>
                ) : (
                  <ul aria-label={title} className="grid gap-4">
                    {items.map((source) => (
                      <SourceRow key={source.id} source={source} />
                    ))}
                  </ul>
                )}
              </section>
            </div>
          )
        }
      </Loaded>
    </>
  );
}

function Given({ sources }: { sources: SecretSourceView[] }) {
  const { slug, access } = useOrg();
  const bindings = useSecretBindings(slug);
  const [adding, setAdding] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">What sessions get</CardTitle>
        <CardDescription>
          {access.manageSecrets
            ? 'If two set the same variable, the one that a session chose wins, then the one of its project. Personal ones only fill what is left.'
            : 'You choose the optional ones when you start a session, or under “Connections” in its header. What administrators set wins over your own.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-4">
        <Loaded query={bindings} failure="What sessions get could not be loaded" headingAs="h3">
          {({ items }) =>
            items.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nothing yet. A connection alone gives no session anything.
              </p>
            ) : (
              <BindingList label="What sessions get" bindings={items} />
            )
          }
        </Loaded>
        {sources.length > 0 && (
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
        )}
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

function CheckBadge({ source }: { source: SecretSourceView }) {
  const { validation } = source;
  const missing = awaitsSignIn(source);
  if (missing !== null) {
    return <Badge variant="warning">{missing === 'sign_in' ? 'Needs a sign-in' : 'Needs an account'}</Badge>;
  }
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
  const { id, name, scope, config, projectId, status, validation, bindings } = source;
  const place = sourcePlace(source);
  const facts: Fact[] = [
    ...(place === null
      ? []
      : [{ name: 'Reads', value: <code className="font-mono text-xs wrap-anywhere">{place}</code> }]),
    {
      name: 'For',
      value:
        scope === 'personal'
          ? 'Your sessions'
          : projectId === null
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
              {scope === 'personal' && <Badge variant="secondary">Only yours</Badge>}
              <Badge variant="outline">{SOURCE_NAMES[config.kind]}</Badge>
              <CheckBadge source={source} />
              <EnabledBadge disabled={status === 'disabled'} />
            </span>
          </div>
          <Facts label={`About ${name}`} facts={facts} />
        </CardContent>
      </Card>
    </li>
  );
}
