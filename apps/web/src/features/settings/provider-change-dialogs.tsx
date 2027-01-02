import {
  type ComputeKind,
  type ProviderProfileDetail,
  type RemovingProfile,
  UpdateProviderProfile,
} from '@yoke/contracts';
import { useNavigate } from '@tanstack/react-router';
import { toast } from '@yoke/ui';
import { hasCode } from '../../api/api-error.ts';
import {
  useDeleteProviderProfile,
  useDisableProviderProfile,
  useEnableProviderProfile,
  useRemoveProviderProfileNow,
  useRenameProviderProfile,
} from '../../api/queries.ts';
import { PROVIDER_NAMES } from '../providers/providers.ts';
import { useOrg } from '../shell/org-context.ts';
import { ConfirmDialog } from './confirm-dialog.tsx';
import { credentialWords } from './provider-form-values.ts';
import { RenameDialog } from './rename-dialog.tsx';

interface ChangeProps {
  profile: ProviderProfileDetail;
  onClose: () => void;
}

const NAME_LIMIT = UpdateProviderProfile.shape.name.unwrap().maxLength ?? undefined;

export function RenameProviderDialog({ profile, onClose }: ChangeProps) {
  const { slug } = useOrg();
  const rename = useRenameProviderProfile(slug, profile.id);
  return (
    <RenameDialog
      name={profile.name}
      limit={NAME_LIMIT}
      isPending={rename.isPending}
      error={rename.error}
      onEdit={rename.reset}
      onClose={onClose}
      onRename={(name) => {
        rename.mutate(name, {
          onSuccess: () => {
            toast({ variant: 'success', title: `${profile.name} is now called ${name}` });
            onClose();
          },
        });
      }}
    >
      Its sessions show the new name. Nothing else changes.
    </RenameDialog>
  );
}

export function EnableDialog({
  profile,
  version,
  onEnabled,
  onClose,
}: ChangeProps & { version: number; onEnabled?: () => void }) {
  const { slug } = useOrg();
  const enable = useEnableProviderProfile(slug, profile.id);
  const first = profile.versions.length === 1;
  return (
    <ConfirmDialog
      title={`Enable version ${String(version)} of ${profile.name}?`}
      action="Enable"
      isPending={enable.isPending}
      error={enable.error}
      onClose={onClose}
      onConfirm={() => {
        enable.mutate(version, {
          onSuccess: () => {
            toast({ variant: 'success', title: `${profile.name} is enabled` });
            onClose();
            onEnabled?.();
          },
        });
      }}
    >
      New sessions can choose it from now on.
      {!first &&
        ' Sessions that already exist keep the version they started with, and running machines are left alone. If this version has new credentials, earlier versions use them too.'}
    </ConfirmDialog>
  );
}

export function DisableDialog({ profile, onClose }: ChangeProps) {
  const { slug } = useOrg();
  const disable = useDisableProviderProfile(slug, profile.id);
  return (
    <ConfirmDialog
      title={`Disable ${profile.name}?`}
      action="Disable"
      destructive
      isPending={disable.isPending}
      error={disable.error}
      onClose={onClose}
      onConfirm={() => {
        disable.mutate(undefined, {
          onSuccess: () => {
            toast({ variant: 'success', title: `${profile.name} is disabled` });
            onClose();
          },
        });
      }}
    >
      No new session can use it. Sessions with a running machine are left alone and can go on. When such a
      machine is gone, its session cannot get another one until you enable the provider again.
    </ConfirmDialog>
  );
}

export function DeleteDialog({ profile, onClose }: ChangeProps) {
  const { slug } = useOrg();
  const navigate = useNavigate();
  const remove = useDeleteProviderProfile(slug, profile.id);
  const { name, kind, credentialsReplaced } = profile;
  const provider = PROVIDER_NAMES[kind];
  const credential = credentialWords(kind);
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
          onSuccess: ({ state }) => {
            toast({
              variant: 'success',
              title: state === 'removed' ? `${name} was deleted` : `${name} is being removed`,
            });
            void navigate({ to: '/o/$orgSlug/settings/providers', params: { orgSlug: slug } });
          },
        });
      }}
    >
      No session can use it again, and this cannot be undone. Past sessions and usage reports keep its name.
      If it ever had machines, leftover ones are destroyed first.
      {kind !== 'local' && ` Keep its ${credential} active at ${provider} until that is done.`}
      {credentialsReplaced &&
        ` Its ${credential} was replaced: machines in an earlier ${provider} account cannot be found.`}
    </ConfirmDialog>
  );
}

const EXPIRE_LATE = 'Leftover machines should expire by themselves, which can take days. Check the console.';

/** What becomes of machines that nobody cleans up. */
const LEFTOVERS: Record<ComputeKind, string | null> = {
  local: null,
  daytona: EXPIRE_LATE,
  railway: EXPIRE_LATE,
  'aws-ec2': 'Stopped instances do not expire. Check the EC2 console and terminate them.',
};

export function RemoveNowDialog({
  profile: { id, name, kind },
  onClose,
}: {
  profile: RemovingProfile;
  onClose: () => void;
}) {
  const { slug } = useOrg();
  const remove = useRemoveProviderProfileNow(slug, id);
  const done = () => {
    toast({ variant: 'success', title: `${name} was removed` });
    onClose();
  };
  return (
    <ConfirmDialog
      title={`Remove ${name} anyway?`}
      action="Remove anyway"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        remove.mutate(undefined, {
          onSuccess: done,
          onError: (error) => {
            // The cleanup was faster.
            if (hasCode(error, 'not_found')) done();
          },
        });
      }}
    >
      This ends the cleanup now. Machines may remain. {LEFTOVERS[kind]}
    </ConfirmDialog>
  );
}
