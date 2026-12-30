import type { ProviderProfileView, RemovingProfile } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Alert, Badge, Button, Card, CardContent, EmptyState, PageHeader } from '@yoke/ui';
import { Plus, Server } from 'lucide-react';
import { useState } from 'react';
import { useProviderProfiles } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { capabilityFacts, PROVIDER_NAMES } from '../providers/providers.ts';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { RemoveNowDialog } from './provider-change-dialogs.tsx';
import { credentialWords, PROVIDER_FORMS } from './provider-form-values.ts';
import { EnabledBadge, Facts, Fingerprint, LastUsed, Problems, ValidationBadge } from './provider-status.tsx';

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
        actions={add}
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
            <ul aria-label="Compute providers" className="grid gap-4">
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
            </ul>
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

function ProviderRow({ profile }: { profile: ProviderProfileView }) {
  const { slug } = useOrg();
  const { id, name, kind, disabled, validation, credential } = profile;
  return (
    <li>
      <Card className="relative transition-colors hover:bg-muted/50">
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="min-w-0 text-base font-semibold">
              <Link
                to="/o/$orgSlug/settings/providers/$profileId"
                params={{ orgSlug: slug, profileId: id }}
                // The whole card is the target; the link itself stays the only control in it.
                className="rounded-sm break-words after:absolute after:inset-0"
              >
                {name}
              </Link>
            </h2>
            <span className="text-sm text-muted-foreground">{PROVIDER_NAMES[kind]}</span>
            <span className="flex gap-2 sm:ml-auto">
              <ValidationBadge state={validation.state} />
              <EnabledBadge disabled={disabled} />
            </span>
          </div>
          {validation.state === 'invalid' && <Problems kind={kind} problems={validation.problems} />}
          <Facts
            wide
            label={`About ${name}`}
            facts={[
              ...capabilityFacts(profile),
              ...(credential
                ? [
                    {
                      name: PROVIDER_FORMS[kind].credentialName,
                      value: <Fingerprint credential={credential} />,
                    },
                    {
                      name: `${PROVIDER_FORMS[kind].credentialName} last used`,
                      value: <LastUsed at={credential.lastUsedAt} />,
                    },
                  ]
                : []),
            ]}
          />
        </CardContent>
      </Card>
    </li>
  );
}

/** Deleted, but its credentials are needed until its provider is cleaned up. */
function RemovingRow({ profile, onRemoveNow }: { profile: RemovingProfile; onRemoveNow: () => void }) {
  const { access } = useOrg();
  const { name, kind, error } = profile;
  return (
    <li>
      <Card>
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="min-w-0 text-base font-semibold break-words">{name}</h2>
            <span className="text-sm text-muted-foreground">{PROVIDER_NAMES[kind]}</span>
            <Badge variant="outline" className="sm:ml-auto">
              Removing…
            </Badge>
          </div>
          {error !== null && (
            <Alert variant="destructive" title="The cleanup could not finish and is tried again">
              <span className="wrap-anywhere">{error}</span>
            </Alert>
          )}
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <p className="text-sm text-muted-foreground">
              {kind === 'local'
                ? 'Leftover machines are destroyed first.'
                : `Keep this ${credentialWords(kind)} active at ${PROVIDER_NAMES[kind]} until removal finishes.`}
            </p>
            {access.manageProviders && (
              <Button variant="outline" size="sm" aria-label={`Remove anyway: ${name}`} onClick={onRemoveNow}>
                Remove anyway
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </li>
  );
}
