import { CreateInvitation, type Invitation } from '@yoke/contracts';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  Alert,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  Pagination,
  RadioGroup,
  RadioGroupItem,
  RelativeTime,
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeader,
  TableRow,
  toast,
} from '@yoke/ui';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import { errorMessage, invalidFields } from '../../api/api-error.ts';
import { useCreateInvitation, useInvitations, useRevokeInvitation } from '../../api/governance-queries.ts';
import { sentence } from '../../lib/format.ts';
import { useCursorPages } from '../../lib/use-cursor-pages.ts';
import { useIdempotencyKey } from '../../lib/use-idempotency-key.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { INVITATION_STATUS, ROLES, rolesUpTo } from './members.ts';

const COLUMNS = ['Address', 'Role', 'Status', 'Invited by', 'Expires'];

export function Invitations() {
  const { slug } = useOrg();
  const { cursor, pageNumber, controls } = useCursorPages();
  const invitations = useInvitations(slug, cursor);
  const [revoking, setRevoking] = useState<Invitation | null>(null);
  return (
    <div className="grid grid-cols-1 gap-3">
      <div className="grid gap-1">
        <h2 className="text-base font-semibold">Invitations</h2>
        <p className="text-sm text-muted-foreground">
          No email is sent: tell people yourself. An invitation is accepted when somebody signs in with that
          address.
        </p>
      </div>
      <Loaded query={invitations} failure="The invitations could not be loaded" headingAs="h3">
        {({ items, nextCursor }) => (
          <>
            <Table label="Invitations">
              <TableHeader>
                <TableRow>
                  {COLUMNS.map((column) => (
                    <TableHead key={column} scope="col">
                      {column}
                    </TableHead>
                  ))}
                  <TableHead scope="col">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.length === 0 && (
                  <TableEmpty colSpan={COLUMNS.length + 1}>Nobody was invited yet.</TableEmpty>
                )}
                {items.map((invitation) => (
                  <InvitationRow
                    key={invitation.id}
                    invitation={invitation}
                    onRevoke={() => {
                      setRevoking(invitation);
                    }}
                  />
                ))}
              </TableBody>
            </Table>
            {(pageNumber > 1 || nextCursor !== null) && (
              <Pagination label="Invitation pages" {...controls(nextCursor)}>
                Page {pageNumber}
              </Pagination>
            )}
          </>
        )}
      </Loaded>
      {revoking && (
        <RevokeDialog
          invitation={revoking}
          onClose={() => {
            setRevoking(null);
          }}
        />
      )}
    </div>
  );
}

function InvitationRow({ invitation, onRevoke }: { invitation: Invitation; onRevoke: () => void }) {
  const { email, role, status, invitedBy, expiresAt } = invitation;
  const { name, variant } = INVITATION_STATUS[status];
  const open = status === 'pending' || status === 'expired';
  return (
    <TableRow>
      <TableCell className="font-medium whitespace-nowrap">{email}</TableCell>
      <TableCell label="Role">{ROLES[role].name}</TableCell>
      <TableCell label="Status">
        <Badge variant={variant}>{name}</Badge>
      </TableCell>
      <TableCell label="Invited by" className="whitespace-nowrap">
        {invitedBy?.displayName ?? 'Former member'}
      </TableCell>
      <TableCell label="Expires" className="whitespace-nowrap">
        {open ? <RelativeTime value={expiresAt} /> : '–'}
      </TableCell>
      <TableCell className="text-right">
        {status === 'pending' && (
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive"
            aria-label={`Revoke the invitation of ${email}`}
            onClick={onRevoke}
          >
            Revoke
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

function RevokeDialog({ invitation, onClose }: { invitation: Invitation; onClose: () => void }) {
  const { slug } = useOrg();
  const revoke = useRevokeInvitation(slug);
  return (
    <ConfirmDialog
      title={`Revoke the invitation of ${invitation.email}?`}
      action="Revoke"
      destructive
      isPending={revoke.isPending}
      error={revoke.error}
      onClose={onClose}
      onConfirm={() => {
        revoke.mutate(invitation.id, {
          onSuccess: () => {
            toast({ variant: 'success', title: 'The invitation was revoked' });
            onClose();
          },
        });
      }}
    >
      Signing in with this address no longer leads into the organization. You can invite it again.
    </ConfirmDialog>
  );
}

const InviteValues = z.object({
  email: z
    .string()
    .trim()
    .refine((email) => CreateInvitation.shape.email.safeParse(email).success, 'Enter an email address.'),
  role: CreateInvitation.shape.role.unwrap(),
});
type InviteValues = z.infer<typeof InviteValues>;

/** Open while it is rendered. */
export function InviteDialog({ onClose }: { onClose: () => void }) {
  const { slug, organization } = useOrg();
  const create = useCreateInvitation(slug);
  const idempotencyKey = useIdempotencyKey();
  const form = useForm<InviteValues>({
    resolver: zodResolver(InviteValues),
    defaultValues: { email: '', role: 'member' },
  });
  const { errors } = form.formState;
  const submit = form.handleSubmit((input) => {
    create.mutate(
      { input, idempotencyKey: idempotencyKey(input) },
      {
        onSuccess: () => {
          toast({ variant: 'success', title: `${input.email} is invited` });
          onClose();
        },
        onError: (error) => {
          const field = invalidFields(error).find(({ path }) => path === 'email');
          if (field) form.setError('email', { message: sentence(field.message) });
          else form.setError('root', { message: sentence(errorMessage(error)) });
        },
      },
    );
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite to {organization.name}</DialogTitle>
          <DialogDescription>
            No email is sent. Tell the person to sign in with this address; that accepts the invitation.
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid grid-cols-1 gap-5"
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          <Field label="Email address" required error={errors.email?.message}>
            <Input type="email" autoComplete="off" {...form.register('email')} />
          </Field>
          <Controller
            control={form.control}
            name="role"
            render={({ field }) => (
              <Field label="Role">
                <RadioGroup
                  value={field.value}
                  onValueChange={(role) => {
                    field.onChange(role);
                  }}
                >
                  {rolesUpTo(organization.role).map((role) => (
                    <RadioGroupItem
                      key={role}
                      value={role}
                      label={ROLES[role].name}
                      description={ROLES[role].description}
                    />
                  ))}
                </RadioGroup>
              </Field>
            )}
          />
          {errors.root && (
            <Alert variant="destructive" title="The invitation was not created">
              {errors.root.message}
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={create.isPending}>
              Invite
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
