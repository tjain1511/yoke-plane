import type { ComputeKind, ProviderProfileDetail } from '@yoke/contracts';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  Alert,
  Button,
  Field,
  FormSection,
  PageHeader,
  Panel,
  RadioGroup,
  RadioGroupItem,
  SaveBar,
} from '@yoke/ui';
import { useState } from 'react';
import { useProviderProfile, useProviderProfiles } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { PROVIDER_NAMES } from '../providers/providers.ts';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { EnableDialog } from './provider-change-dialogs.tsx';
import { CreateProviderForm } from './provider-form.tsx';
import { NewVersionDialog } from './provider-page.tsx';
import { VersionCheck } from './provider-status.tsx';
import { Step } from './steps.tsx';

const STEPS = ['Provider', 'Settings', 'Validate', 'Enable'] as const;

const KINDS: Record<ComputeKind, string> = {
  daytona: 'Sandboxes in the cloud of Daytona, billed to your own account.',
  'aws-ec2': 'Virtual machines in your own AWS account. A paused machine keeps its disk.',
  railway: 'Sandboxes in a project of your Railway workspace. They cannot be paused.',
  local: 'A process next to the worker, without isolation. For development only.',
};

export function NewProviderPage() {
  useDocumentTitle('Add a compute provider');
  const { access } = useOrg();
  const { profile: profileId } = useSearch({ from: '/o/$orgSlug/settings/providers/new' });
  if (!access.manageProviders) return <NoPermission need="the admin role to add a compute provider" />;
  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Add a compute provider"
        description="Sessions can use it after the last step. You can stop after any step and go on later."
      />
      {profileId ? <SavedSteps profileId={profileId} /> : <FirstSteps />}
    </div>
  );
}

/** Choosing a kind and its settings. Nothing is stored before the end of the second step. */
function FirstSteps() {
  const { slug } = useOrg();
  const profiles = useProviderProfiles(slug);
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<ComputeKind | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  return (
    <Loaded query={profiles} failure="The kinds of provider could not be loaded">
      {({ offeredKinds: kinds }) => {
        const kind = chosen ?? kinds[0];
        if (!kind) return <Alert title="This installation offers no kind of provider." />;
        if (confirmed) {
          return (
            <Step steps={STEPS} index={1} title={`Settings of ${PROVIDER_NAMES[kind]}`}>
              <CreateProviderForm
                kind={kind}
                leave={
                  <Button
                    variant="outline"
                    onClick={() => {
                      setConfirmed(false);
                    }}
                  >
                    Back
                  </Button>
                }
                onSaved={({ id }) => {
                  void navigate({
                    to: '/o/$orgSlug/settings/providers/new',
                    params: { orgSlug: slug },
                    search: { profile: id },
                    replace: true,
                  });
                }}
              />
            </Step>
          );
        }
        return (
          <Step steps={STEPS} index={0} title="Which provider?">
            <FormSection>
              <Field label="Provider">
                <RadioGroup
                  value={kind}
                  onValueChange={(value) => {
                    setChosen(value as ComputeKind);
                  }}
                >
                  {kinds.map((option) => (
                    <RadioGroupItem
                      key={option}
                      value={option}
                      label={PROVIDER_NAMES[option]}
                      description={KINDS[option]}
                    />
                  ))}
                </RadioGroup>
              </Field>
            </FormSection>
            <SaveBar>
              <Button asChild variant="outline">
                <Link to="/o/$orgSlug/settings/providers" params={{ orgSlug: slug }}>
                  Cancel
                </Link>
              </Button>
              <Button
                onClick={() => {
                  setConfirmed(true);
                }}
              >
                Continue
              </Button>
            </SaveBar>
          </Step>
        );
      }}
    </Loaded>
  );
}

function SavedSteps({ profileId }: { profileId: string }) {
  const { slug } = useOrg();
  const profile = useProviderProfile(slug, profileId);
  return (
    <Loaded query={profile} failure="The compute provider could not be loaded">
      {(data) => <LastSteps profile={data} />}
    </Loaded>
  );
}

/** Validating and enabling the latest version. */
function LastSteps({ profile }: { profile: ProviderProfileDetail }) {
  const { slug } = useOrg();
  const navigate = useNavigate();
  const [open, setOpen] = useState<'enable' | 'version' | null>(null);
  const [version] = profile.versions;
  if (!version) return null;
  const { state } = version.validation;
  const enabled = version.current && !profile.disabled;
  const params = { orgSlug: slug, profileId: profile.id };
  const close = () => {
    setOpen(null);
  };
  return (
    <Step
      steps={STEPS}
      index={state !== 'valid' ? 2 : enabled ? STEPS.length : 3}
      title={
        state !== 'valid'
          ? `Validate ${profile.name}`
          : enabled
            ? `${profile.name} is ready`
            : `Enable ${profile.name}`
      }
    >
      <Panel>
        {state === 'draft' && (
          <p className="text-sm text-muted-foreground">
            This asks {PROVIDER_NAMES[profile.kind]} whether the credentials work and the settings are
            possible. It starts no machine and costs nothing.
          </p>
        )}
        {state === 'valid' && !enabled && (
          <Alert variant="success" title={`${PROVIDER_NAMES[profile.kind]} accepted everything`}>
            Enable it to let new sessions use it.
          </Alert>
        )}
        <VersionCheck profile={profile} version={version} prominent />
      </Panel>
      <SaveBar>
        <Button asChild variant="outline">
          <Link to="/o/$orgSlug/settings/providers/$profileId" params={params}>
            {enabled ? 'Show the provider' : 'Finish later'}
          </Link>
        </Button>
        {state === 'invalid' && profile.kind !== 'local' && (
          <Button
            onClick={() => {
              setOpen('version');
            }}
          >
            Change the settings
          </Button>
        )}
        {state === 'valid' && !enabled && (
          <Button
            onClick={() => {
              setOpen('enable');
            }}
          >
            Enable
          </Button>
        )}
      </SaveBar>
      {open === 'version' && <NewVersionDialog profile={profile} onClose={close} />}
      {open === 'enable' && (
        <EnableDialog
          profile={profile}
          version={version.version}
          onClose={close}
          onEnabled={() => {
            void navigate({ to: '/o/$orgSlug/settings/providers/$profileId', params });
          }}
        />
      )}
    </Step>
  );
}
