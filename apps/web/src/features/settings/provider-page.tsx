import type { ProviderProfileDetail, ProviderProfileVersionView } from '@yoke/contracts';
import { Link, useParams } from '@tanstack/react-router';
import {
  Alert,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  EmptyState,
  type Fact,
  Facts,
  PageHeader,
  Panel,
  RelativeTime,
  Section,
  toast,
} from '@yoke/ui';
import { Server } from 'lucide-react';
import { useState } from 'react';
import { hasCode } from '../../api/api-error.ts';
import { useProviderProfile, useProviderRegions } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { PROVIDER_NAMES } from '../providers/providers.ts';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import {
  DeleteDialog,
  DisableDialog,
  EnableDialog,
  NoteDialog,
  RenameProviderDialog,
} from './provider-change-dialogs.tsx';
import { EndingActions } from './ending-actions.tsx';
import { INSTALLABLE, PROVIDER_FORMS, toValues } from './provider-form-values.ts';
import { NewVersionForm } from './provider-form.tsx';
import { regionAdvice } from './region-advice.ts';
import { EnabledBadge, Fingerprint, LastUsed, ValidationBadge, VersionCheck } from './provider-status.tsx';

export function ProviderPage() {
  useDocumentTitle('Compute provider');
  const { profileId } = useParams({ from: '/o/$orgSlug/settings/providers/$profileId' });
  const { slug } = useOrg();
  const profile = useProviderProfile(slug, profileId);
  if (hasCode(profile.error, 'not_found') || hasCode(profile.error, 'validation_failed')) {
    return (
      <EmptyState
        headingAs="h1"
        icon={Server}
        title="Compute provider not found"
        description="The address may be wrong, or it belongs to another organization."
        action={
          <Button asChild variant="outline">
            <Link to="/o/$orgSlug/settings/providers" params={{ orgSlug: slug }}>
              All compute providers
            </Link>
          </Button>
        }
      />
    );
  }
  return (
    <Loaded query={profile} failure="The compute provider could not be loaded" headingAs="h1">
      {(data) => <Provider profile={data} />}
    </Loaded>
  );
}

type Open =
  { dialog: 'version' | 'rename' | 'note' | 'disable' | 'delete' } | { dialog: 'enable'; version: number };

function Provider({ profile }: { profile: ProviderProfileDetail }) {
  const { access, slug } = useOrg();
  const regions = useProviderRegions(slug).data?.items;
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => {
    setOpen(null);
  };
  const { name, note, kind, disabled, versions } = profile;
  const region = versions.find(({ current }) => current)?.config['region'];
  const advice = regionAdvice(regions, kind, typeof region === 'string' ? region : '');
  return (
    <>
      <PageHeader
        title={name}
        status={<EnabledBadge disabled={disabled} />}
        description={`${PROVIDER_NAMES[kind]}. A version never changes: to change a setting, add another one.`}
        actions={
          access.manageProviders && (
            <>
              <Button
                variant="outline"
                onClick={() => {
                  setOpen({ dialog: 'rename' });
                }}
              >
                Rename
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setOpen({ dialog: 'note' });
                }}
              >
                {note === null ? 'Add a note' : 'Edit note'}
              </Button>
            </>
          )
        }
        action={
          access.manageProviders &&
          kind !== 'local' && (
            <Button
              onClick={() => {
                setOpen({ dialog: 'version' });
              }}
            >
              New version
            </Button>
          )
        }
      />
      <div className="grid grid-cols-1 gap-8">
        {note !== null && (
          <Section title="Note" description="People see it when they choose a provider.">
            <Panel>
              <p className="text-sm wrap-anywhere">{note}</p>
            </Panel>
          </Section>
        )}
        {disabled && (
          <Alert title="New sessions cannot use this provider">
            {access.manageProviders
              ? 'Validate a version and enable it.'
              : 'An administrator can enable a version that passed validation.'}
          </Alert>
        )}
        {advice?.isWarning && (
          <Alert variant="warning" title="Terminals and desktops could be faster">
            {advice.text} A new version can have another region.
          </Alert>
        )}
        <ul aria-label="Versions" className="grid grid-cols-1 gap-8">
          {versions.map((version) => (
            <Version
              key={version.version}
              profile={profile}
              version={version}
              onEnable={() => {
                setOpen({ dialog: 'enable', version: version.version });
              }}
            />
          ))}
        </ul>
        {access.manageProviders && (
          <EndingActions
            what="this provider"
            disable={
              !disabled && {
                description: 'New sessions cannot use it until a version is enabled again.',
                onClick: () => {
                  setOpen({ dialog: 'disable' });
                },
              }
            }
            remove={{
              description: 'Its machines are cleaned up first. Its credentials are deleted after that.',
              onClick: () => {
                setOpen({ dialog: 'delete' });
              },
            }}
          />
        )}
      </div>
      {open?.dialog === 'rename' && <RenameProviderDialog profile={profile} onClose={close} />}
      {open?.dialog === 'note' && <NoteDialog profile={profile} onClose={close} />}
      {open?.dialog === 'disable' && <DisableDialog profile={profile} onClose={close} />}
      {open?.dialog === 'delete' && <DeleteDialog profile={profile} onClose={close} />}
      {open?.dialog === 'enable' && <EnableDialog profile={profile} version={open.version} onClose={close} />}
      {open?.dialog === 'version' && <NewVersionDialog profile={profile} onClose={close} />}
    </>
  );
}

function Version({
  profile,
  version,
  onEnable,
}: {
  profile: ProviderProfileDetail;
  version: ProviderProfileVersionView;
  onEnable: () => void;
}) {
  const { access } = useOrg();
  const { credential, validation, createdAt } = version;
  const { credentialName } = PROVIDER_FORMS[profile.kind];
  const inUse = version.current && !profile.disabled;
  const canEnable = access.manageProviders && validation.state === 'valid' && !inUse;
  return (
    <li>
      <Section
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            Version {version.version}
            {inUse && <Badge variant="info">Used by new sessions</Badge>}
            <ValidationBadge state={validation.state} />
          </span>
        }
        description={
          <>
            Created <RelativeTime value={createdAt} />
          </>
        }
        action={
          canEnable && (
            <Button size="sm" aria-label={`Enable: version ${String(version.version)}`} onClick={onEnable}>
              Enable
            </Button>
          )
        }
      >
        <Panel className="items-start gap-x-8 lg:grid-cols-2">
          {profile.kind !== 'local' && (
            <Facts
              label={`Settings of version ${String(version.version)}`}
              facts={[
                ...settingFacts(profile, version),
                { name: credentialName, value: <Fingerprint credential={credential} /> },
                { name: `${credentialName} last used`, value: <LastUsed at={credential?.lastUsedAt} /> },
              ]}
            />
          )}
          <VersionCheck profile={profile} version={version} />
        </Panel>
      </Section>
    </li>
  );
}

/** Only what somebody chose. */
function settingFacts({ kind }: ProviderProfileDetail, { config }: ProviderProfileVersionView): Fact[] {
  const { settings, harnesses, latest } = toValues(kind, '', config);
  return [
    ...PROVIDER_FORMS[kind].settings.map(({ name, label, choices }) => {
      const value = settings[name] ?? '';
      return { name: label, value: choices?.[value] ?? value };
    }),
    ...INSTALLABLE.map((kind) => ({
      name: `Installs ${HARNESS_NAMES[kind]}`,
      value: latest[kind] ? 'Always latest' : harnesses[kind],
    })),
  ].filter(({ value }) => value !== '');
}

export function NewVersionDialog({
  profile,
  onClose,
}: {
  profile: ProviderProfileDetail;
  onClose: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>New version of {profile.name}</DialogTitle>
          <DialogDescription>
            Nothing changes until you have validated and enabled it. Existing sessions keep their version.
          </DialogDescription>
        </DialogHeader>
        <NewVersionForm
          profile={profile}
          leave={
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
          }
          onSaved={({ versions }) => {
            toast({
              variant: 'success',
              title: `Version ${String(versions[0]?.version)} was created`,
              description: 'Validate it next.',
            });
            onClose();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
