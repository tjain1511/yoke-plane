import type { ProviderProfileView, RemovingProfile } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Alert, Badge, Button, EmptyState, List, ListRow, PageHeader } from '@yoke/ui';
import { Plus, Server } from 'lucide-react';
import { useState } from 'react';
import { useProviderProfiles } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { factsBesideOutline, outlineText, PROVIDER_NAMES } from '../providers/providers.ts';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { RemoveNowDialog } from './provider-change-dialogs.tsx';
import { credentialWords, PROVIDER_FORMS } from './provider-form-values.ts';
import { EnabledBadge, LastUsed, Problems, ValidationBadge } from './provider-status.tsx';

export function ProvidersPage() {
  useDocumentTitle('Compute providers');
  const { slug, access } = useOrg();
  const profiles = useProviderProfiles(slug);
  // Here and not in its row, which goes before the dialog has said that it worked.
  const [removeNow, setRemoveNow] = useState<RemovingProfile | null>(null);
  const add = access.manageProviders ? (
    <Button asChild>
      <Link to="/o/$orgSlug/settings/providers/new" params={{ orgSlug: slug }}>
        <Plus aria-hidden />
        Add provider
      </Link>
    </Button>
  ) : null;
  return (
    <>
      <PageHeader
        title="Compute providers"
        description="Where the machines of your sessions come from."
        action={
          profiles.data && profiles.data.items.length + profiles.data.removing.length === 0 ? undefined : add
        }
      />
      <Loaded query={profiles} failure="The compute providers could not be loaded">
        {({ items, removing }) =>
          items.length + removing.length === 0 ? (
            <EmptyState
              headingAs="h2"
              icon={Server}
              title="No compute provider yet"
              description={
                access.manageProviders
                  ? 'Sessions need one to start their machines.'
                  : 'Sessions need one to start their machines. An administrator can add it.'
              }
              action={add}
            />
          ) : (
            <List label="Compute providers">
              {items.map((profile) => (
                <ProviderRow key={profile.id} profile={profile} />
              ))}
              {removing.map((profile) => (
                <RemovingRow
                  key={profile.id}
                  profile={profile}
                  onRemoveNow={() => {
                    setRemoveNow(profile);
                  }}
                />
              ))}
            </List>
          )
        }
      </Loaded>
      {removeNow && (
        <RemoveNowDialog
          profile={removeNow}
          onClose={() => {
            setRemoveNow(null);
          }}
        />
      )}
    </>
  );
}

/** What tells providers apart. Everything else is on the page of each. */
const LISTED = ['Isolation', 'Largest machine'];

function ProviderRow({ profile }: { profile: ProviderProfileView }) {
  const { slug } = useOrg();
  const { id, name, note, machine, kind, disabled, validation, credential } = profile;
  return (
    <ListRow
      linked
      title={
        <Link to="/o/$orgSlug/settings/providers/$profileId" params={{ orgSlug: slug, profileId: id }}>
          {name}
        </Link>
      }
      status={
        <>
          <EnabledBadge disabled={disabled} />
          <ValidationBadge state={validation.state} />
        </>
      }
      description={note}
      meta={[
        PROVIDER_NAMES[kind],
        outlineText(machine),
        ...factsBesideOutline(profile)
          .filter(({ name }) => LISTED.includes(name))
          .map(({ name, value }) => `${name}: ${value}`),
        credential && (
          <>
            {PROVIDER_FORMS[kind].credentialName} last used: <LastUsed at={credential.lastUsedAt} />
          </>
        ),
      ]}
    >
      {validation.state === 'invalid' && <Problems kind={kind} problems={validation.problems} />}
    </ListRow>
  );
}

/** Deleted, but its credentials are needed until its provider is cleaned up. */
function RemovingRow({ profile, onRemoveNow }: { profile: RemovingProfile; onRemoveNow: () => void }) {
  const { access } = useOrg();
  const { name, kind, error } = profile;
  return (
    <ListRow
      title={name}
      status={<Badge variant="outline">Removing…</Badge>}
      meta={[
        PROVIDER_NAMES[kind],
        kind === 'local'
          ? 'Leftover machines are destroyed first.'
          : `Keep this ${credentialWords(kind)} active at ${PROVIDER_NAMES[kind]} until removal finishes.`,
      ]}
      actions={
        access.manageProviders && (
          <Button variant="outline" size="sm" aria-label={`Remove anyway: ${name}`} onClick={onRemoveNow}>
            Remove anyway
          </Button>
        )
      }
    >
      {error !== null && (
        <Alert variant="destructive" title="The cleanup could not finish and is tried again">
          <span className="wrap-anywhere">{error}</span>
        </Alert>
      )}
    </ListRow>
  );
}
