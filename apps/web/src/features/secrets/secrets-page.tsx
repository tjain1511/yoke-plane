import type { SecretSourceView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, Button, EmptyState, List, ListRow, PageHeader, Panel, RelativeTime, Section } from '@yoke/ui';
import { LockKeyhole, Plus } from 'lucide-react';
import { useState } from 'react';
import { useProjects } from '../../api/queries.ts';
import { useSecretBindings, useSecretSources } from '../../api/secrets-queries.ts';
import { sentence } from '../../lib/format.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { useNow } from '../../lib/use-now.ts';
import { EnabledBadge } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { BindingDialog } from './binding-dialog.tsx';
import { BindingList } from './binding-list.tsx';
import { ExposureNote } from './exposure-note.tsx';
import { GithubTokenSection } from './github-token.tsx';
import { awaitsSignIn, signInEnd, SOURCE_NAMES, sourcePlace } from './secrets.ts';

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
  const isEmpty = sources.data?.items.length === 0 && bindings.data?.items.length === 0;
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
        action={isEmpty ? undefined : add}
      />
      <Loaded query={sources} failure="The connections could not be loaded">
        {({ items }) =>
          items.length === 0 && bindings.data?.items.length === 0 ? (
            <div className="grid grid-cols-1 gap-8">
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
              <GithubTokenSection />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-8">
              {items.length === 0 ? (
                <Panel>
                  <p className="text-sm text-muted-foreground">
                    {access.manageSecrets
                      ? 'None yet.'
                      : 'You have none of your own. Nobody else sees or gets what you add here.'}
                  </p>
                </Panel>
              ) : (
                <List label={title}>
                  {items.map((source) => (
                    <SourceRow key={source.id} source={source} />
                  ))}
                </List>
              )}
              <Given sources={items} />
              <GithubTokenSection />
              <ExposureNote />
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
    <Section
      title="What sessions get"
      description={
        access.manageSecrets
          ? 'If two set the same variable, the one that a session chose wins, then the one of its project. Personal ones only fill what is left.'
          : 'You choose the optional ones when you start a session, or under “Connections” in its header. What administrators set wins over your own.'
      }
      action={
        sources.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setAdding(true);
            }}
          >
            Give sessions a secret
          </Button>
        )
      }
    >
      <Loaded query={bindings} failure="What sessions get could not be loaded" headingAs="h3">
        {({ items }) =>
          items.length === 0 ? (
            <Panel>
              <p className="text-sm text-muted-foreground">
                Nothing yet. A connection alone gives no session anything.
              </p>
            </Panel>
          ) : (
            <BindingList label="What sessions get" bindings={items} />
          )
        }
      </Loaded>
      {adding && (
        <BindingDialog
          sources={sources}
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
    </Section>
  );
}

function CheckBadge({ source }: { source: SecretSourceView }) {
  const { validation, failure } = source;
  const missing = awaitsSignIn(source);
  if (missing !== null) {
    return <Badge variant="warning">{missing === 'sign_in' ? 'Needs a sign-in' : 'Needs an account'}</Badge>;
  }
  if (failure !== null) return <Badge variant="warning">Failing</Badge>;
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
  const { id, name, scope, config, projectId, status, validation, bindings, failure } = source;
  const end = signInEnd(source.signIn, useNow());
  const place = sourcePlace(source);
  return (
    <ListRow
      linked
      title={
        <Link to="/o/$orgSlug/settings/secrets/$sourceId" params={{ orgSlug: slug, sourceId: id }}>
          {name}
        </Link>
      }
      status={
        <>
          {scope === 'personal' && <Badge variant="outline">Only yours</Badge>}
          <EnabledBadge disabled={status === 'disabled'} />
          <CheckBadge source={source} />
        </>
      }
      meta={[
        SOURCE_NAMES[config.kind],
        place !== null && (
          <span key="place" className="font-mono">
            {place}
          </span>
        ),
        scope === 'personal'
          ? 'For your sessions'
          : projectId === null
            ? 'For every project'
            : `For ${projects.data?.items.find((project) => project.id === projectId)?.name ?? '…'}`,
        bindings === 0
          ? 'Not given to sessions yet'
          : `Given to sessions in ${bindings === 1 ? 'one way' : `${String(bindings)} ways`}`,
        failure !== null && (
          <>
            Failing since <RelativeTime value={failure.since} />
            {source.required
              ? ', so turns do not start'
              : `, affecting ${failure.sessions === 1 ? '1 session' : `${String(failure.sessions)} sessions`}`}
          </>
        ),
        end !== null && !end.ended && sentence(end.text).slice(0, -1),
        validation.checkedAt !== null && (
          <>
            Checked <RelativeTime value={validation.checkedAt} />
          </>
        ),
      ]}
    />
  );
}
