import {
  type ComputeKind,
  PROVIDER_NOTE_LIMIT,
  type ProviderProfileDetail,
  type RemovingProfile,
  UpdateProviderProfile,
} from '@yoke/contracts';
import { useNavigate } from '@tanstack/react-router';
import {
  Alert,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Textarea,
  toast,
} from '@yoke/ui';
import { useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import {
  useDeleteProviderProfile,
  useDisableProviderProfile,
  useEnableProviderProfile,
  useRemoveProviderProfileNow,
  useRenameProviderProfile,
  useSetProviderProfileNote,
} from '../../api/queries.ts';
import { sentence } from '../../lib/format.ts';
import { outlineText, PROVIDER_NAMES } from '../providers/providers.ts';
import { useOrg } from '../shell/org-context.ts';
import { ConfirmDialog } from './confirm-dialog.tsx';
import { credentialWords, NOTE_HINT } from './provider-form-values.ts';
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

export function NoteDialog({ profile, onClose }: ChangeProps) {
  const { slug } = useOrg();
  const change = useSetProviderProfileNote(slug, profile.id);
  const [text, setText] = useState(profile.note ?? '');
  const facts = outlineText(profile.machine);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Note on {profile.name}</DialogTitle>
          <DialogDescription>
            People see it when they choose a provider. {facts && `“${facts}” is shown with it. `}
            Sessions are not affected.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid grid-cols-1 gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (change.isPending) return;
            change.mutate(text.trim() || null, {
              onSuccess: ({ note }) => {
                toast({
                  variant: 'success',
                  title: `${profile.name} has ${note === null ? 'no note' : 'a new note'}`,
                });
                onClose();
              },
            });
          }}
        >
          <Field
            label="Note"
            hint={`${NOTE_HINT} At most ${String(PROVIDER_NOTE_LIMIT)} characters. Leave it empty for none.`}
          >
            <Textarea
              maxLength={PROVIDER_NOTE_LIMIT}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                change.reset();
              }}
            />
          </Field>
          {change.isError && (
            <Alert variant="destructive" title="The note was not saved">
              {sentence(errorMessage(change.error))}
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={change.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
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
