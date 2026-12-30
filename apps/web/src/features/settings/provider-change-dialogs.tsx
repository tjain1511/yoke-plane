import type { ProviderProfileDetail } from '@yoke/contracts';
import { toast } from '@yoke/ui';
import { useDisableProviderProfile, useEnableProviderProfile } from '../../api/queries.ts';
import { useOrg } from '../shell/org-context.ts';
import { ConfirmDialog } from './confirm-dialog.tsx';

interface ChangeProps {
  profile: ProviderProfileDetail;
  onClose: () => void;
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
