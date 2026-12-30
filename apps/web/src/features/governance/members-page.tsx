import type { Member, Role } from '@yoke/contracts';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  Avatar,
  Button,
  PageHeader,
  Pagination,
  RelativeTime,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toast,
} from '@yoke/ui';
import { UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useMembers, useRemoveMember, useUpdateMember } from '../../api/governance-queries.ts';
import { useCursorPages } from '../../lib/use-cursor-pages.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { Invitations, InviteDialog } from './invitations.tsx';
import { ROLES, rolesUpTo, whyKept } from './members.ts';

const ROUTE = '/o/$orgSlug/settings/members';

export function MembersPage() {
  useDocumentTitle('Members');
  const { slug, access } = useOrg();
  const { invite } = useSearch({ from: ROUTE });
  const navigate = useNavigate({ from: ROUTE });
  return (
    <>
      <PageHeader
        title="Members"
        description={
          access.manageMembers
            ? 'Who belongs to this organization, and what they may do.'
            : 'Who belongs to this organization. Administrators invite people and change roles.'
        }
        actions={
          access.manageMembers && (
            <Button asChild>
              <Link to={ROUTE} params={{ orgSlug: slug }} search={{ invite: true }}>
                <UserPlus aria-hidden />
                Invite
              </Link>
            </Button>
          )
        }
      />
      <div className="grid grid-cols-1 gap-8">
        <Members />
        {access.manageMembers && <Invitations />}
      </div>
      {invite && access.manageMembers && (
        <InviteDialog
          onClose={() => {
            void navigate({ to: '.', search: {}, replace: true });
          }}
        />
      )}
    </>
  );
}

interface Change {
  member: Member;
  next: Role | null;
}

function Members() {
  const { slug, me, organization, access } = useOrg();
  const { cursor, pageNumber, controls } = useCursorPages();
  const members = useMembers(slug, cursor);
  const [change, setChange] = useState<Change | null>(null);
  const close = () => {
    setChange(null);
  };
  return (
    <>
      <Loaded query={members} failure="The members could not be loaded">
        {({ items, nextCursor }) => (
          <div className="grid grid-cols-1 gap-4">
            <Table label="Members">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Name</TableHead>
                  <TableHead scope="col">Role</TableHead>
                  <TableHead scope="col">Joined</TableHead>
                  <TableHead scope="col">Last active</TableHead>
                  {access.manageMembers && (
                    <TableHead scope="col">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((member) => (
                  <MemberRow
                    key={member.user.id}
                    member={member}
                    isSelf={member.user.id === me.user.id}
                    kept={whyKept(
                      organization.role,
                      member,
                      pageNumber === 1 && nextCursor === null ? items : undefined,
                    )}
                    onChange={(next) => {
                      setChange({ member, next });
                    }}
                  />
                ))}
              </TableBody>
            </Table>
            {(pageNumber > 1 || nextCursor !== null) && (
              <Pagination label="Member pages" {...controls(nextCursor)}>
                Page {pageNumber}
              </Pagination>
            )}
          </div>
        )}
      </Loaded>
      {change?.next && <RoleDialog member={change.member} role={change.next} onClose={close} />}
      {change?.next === null && <RemoveDialog member={change.member} onClose={close} />}
    </>
  );
}

interface MemberRowProps {
  member: Member;
  isSelf: boolean;
  /** Why this member cannot be changed. */
  kept: string | null;
  /** The new role, or null to remove them. */
  onChange: (next: Role | null) => void;
}

function MemberRow({ member, isSelf, kept, onChange }: MemberRowProps) {
  const { organization, access } = useOrg();
  const { user, role, joinedAt, lastActiveAt } = member;
  return (
    <TableRow>
      <TableCell>
        <span className="flex items-center gap-3">
          <Avatar decorative name={user.displayName} />
          <span className="grid min-w-0 gap-0.5">
            <span className="font-medium whitespace-nowrap">
              {user.displayName}
              {isSelf && <span className="font-normal text-muted-foreground"> (you)</span>}
            </span>
            <span className="text-xs text-muted-foreground">{user.email}</span>
          </span>
        </span>
      </TableCell>
      <TableCell label="Role">
        {access.manageMembers && kept === null ? (
          <Select
            value={role}
            onValueChange={(next) => {
              if (next !== role) onChange(next as Role);
            }}
          >
            <SelectTrigger aria-label={`Role of ${user.displayName}`} className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {rolesUpTo(organization.role).map((option) => (
                <SelectItem key={option} value={option}>
                  {ROLES[option].name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="grid gap-0.5">
            {ROLES[role].name}
            {access.manageMembers && (
              <span className="text-xs whitespace-nowrap text-muted-foreground @max-xl/table:whitespace-normal">
                {kept}
              </span>
            )}
          </span>
        )}
      </TableCell>
      <TableCell label="Joined" className="whitespace-nowrap">
        <RelativeTime value={joinedAt} />
      </TableCell>
      <TableCell label="Last active" className="whitespace-nowrap">
        {lastActiveAt ? <RelativeTime value={lastActiveAt} /> : 'Never'}
      </TableCell>
      {access.manageMembers && (
        <TableCell className="text-right">
          {kept === null && (
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive"
              aria-label={`Remove ${user.displayName}`}
              onClick={() => {
                onChange(null);
              }}
            >
              Remove
            </Button>
          )}
        </TableCell>
      )}
    </TableRow>
  );
}

function RoleDialog({ member, role, onClose }: { member: Member; role: Role; onClose: () => void }) {
  const { slug, me } = useOrg();
  const update = useUpdateMember(slug);
  const { user } = member;
  const loses = user.id === me.user.id && (role === 'viewer' || role === 'member');
  return (
    <ConfirmDialog
      title={`Change ${user.displayName} from ${ROLES[member.role].name} to ${ROLES[role].name}?`}
      action="Change role"
      isPending={update.isPending}
      error={update.error}
      onClose={onClose}
      onConfirm={() => {
        update.mutate(
          { userId: user.id, role },
          {
            onSuccess: () => {
              toast({ variant: 'success', title: `${user.displayName} is now ${ROLES[role].name}` });
              onClose();
            },
          },
        );
      }}
    >
      {ROLES[role].description} It applies from their next request.
      {loses && ' This is you: only another administrator can give you the role back.'}
    </ConfirmDialog>
  );
}

function RemoveDialog({ member: { user }, onClose }: { member: Member; onClose: () => void }) {
  const { slug, me, organization } = useOrg();
  const remove = useRemoveMember(slug);
  return (
    <ConfirmDialog
      title={`Remove ${user.displayName} from ${organization.name}?`}
      action="Remove"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        remove.mutate(user.id, {
          onSuccess: () => {
            toast({ variant: 'success', title: `${user.displayName} was removed` });
            onClose();
          },
        });
      }}
    >
      {user.id === me.user.id && 'This is you: you lose access at once. '}
      Open pages stop receiving events. Running sessions end and their machines are destroyed, with any work
      that is only there. Personal harness accounts, connectors, connector credentials and API tokens are
      deleted. Conversations and the audit log stay.
    </ConfirmDialog>
  );
}
