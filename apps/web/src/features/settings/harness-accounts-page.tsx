import type { HarnessAccountView } from '@yoke/contracts';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  Badge,
  Button,
  EmptyState,
  PageHeader,
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeader,
  TableRow,
  toast,
} from '@yoke/ui';
import { KeyRound, Plus } from 'lucide-react';
import { useState } from 'react';
import { useHarnessAccounts, useRemoveHarnessAccount } from '../../api/queries.ts';
import { formatDateTime } from '../../lib/format.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { AUTH_MODE_NAMES, COOLING_REASONS, HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { SubscriptionLimits } from '../usage/account-limits.tsx';
import { ConfirmDialog } from './confirm-dialog.tsx';
import { NewAccountDialog, RotateAccountDialog } from './harness-account-dialogs.tsx';
import { Fingerprint, LastUsed } from './provider-status.tsx';

export function HarnessAccountsPage() {
  useDocumentTitle('Harness accounts');
  const { access } = useOrg();
  if (!access.useHarnessAccounts) return <NoPermission need="the member role to use harness accounts" />;
  return <HarnessAccounts />;
}

interface Open {
  dialog: 'rotate' | 'remove';
  account: HarnessAccountView;
}

function HarnessAccounts() {
  const { slug, access } = useOrg();
  const accounts = useHarnessAccounts(slug);
  const { new: adding } = useSearch({ from: '/o/$orgSlug/settings/harness-accounts' });
  const navigate = useNavigate({ from: '/o/$orgSlug/settings/harness-accounts' });
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => {
    setOpen(null);
  };
  const add = (
    <Button asChild>
      <Link to="/o/$orgSlug/settings/harness-accounts" params={{ orgSlug: slug }} search={{ new: true }}>
        <Plus aria-hidden />
        Add account
      </Link>
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Harness accounts"
        description="The logins that agents use to reach their model. A session uses your own account first, then the organization’s."
        actions={add}
      />
      <Loaded query={accounts} failure="The harness accounts could not be loaded">
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState
              headingAs="h2"
              icon={KeyRound}
              title="No harness account yet"
              description="Claude Code, Codex and Antigravity need one before a session can use them."
              action={add}
            />
          ) : (
            <div className="grid grid-cols-1 gap-8">
              <AccountTable
                title="Yours"
                description="Only you can use these."
                empty="You have added no account of your own."
                accounts={items.filter(({ scope }) => scope === 'personal')}
                canChange
                onOpen={setOpen}
              />
              <AccountTable
                title="The organization’s"
                description="Every member can use these. Administrators manage them."
                empty="The organization has no account."
                accounts={items.filter(({ scope }) => scope === 'organization')}
                canChange={access.manageHarnessAccounts}
                onOpen={setOpen}
              />
              <SubscriptionLimits owner="me" />
            </div>
          )
        }
      </Loaded>
      {adding !== undefined && (
        <NewAccountDialog
          harness={adding === true ? undefined : adding}
          onClose={() => {
            void navigate({ to: '.', search: {}, replace: true });
          }}
        />
      )}
      {open?.dialog === 'rotate' && <RotateAccountDialog account={open.account} onClose={close} />}
      {open?.dialog === 'remove' && <RemoveAccountDialog account={open.account} onClose={close} />}
    </>
  );
}

interface AccountTableProps {
  title: string;
  description: string;
  empty: string;
  accounts: HarnessAccountView[];
  canChange: boolean;
  onOpen: (open: Open) => void;
}

const COLUMNS = ['Label', 'Harness', 'Signs in with', 'Credential', 'Last used', 'Status'];

function AccountTable({ title, description, empty, accounts, canChange, onOpen }: AccountTableProps) {
  return (
    <div className="grid grid-cols-1 gap-3">
      <div className="grid gap-1">
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <Table label={title}>
        <TableHeader>
          <TableRow>
            {COLUMNS.map((column) => (
              <TableHead key={column} scope="col">
                {column}
              </TableHead>
            ))}
            {canChange && (
              <TableHead scope="col">
                <span className="sr-only">Actions</span>
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {accounts.length === 0 && (
            <TableEmpty colSpan={COLUMNS.length + (canChange ? 1 : 0)}>{empty}</TableEmpty>
          )}
          {accounts.map((account) => (
            <TableRow key={account.id}>
              <TableCell className="min-w-32 font-medium">{account.label}</TableCell>
              <TableCell label="Harness" className="whitespace-nowrap">
                {HARNESS_NAMES[account.harness]}
              </TableCell>
              <TableCell label="Signs in with" className="whitespace-nowrap">
                {AUTH_MODE_NAMES[account.mode]}
              </TableCell>
              <TableCell label="Credential" className="whitespace-nowrap">
                <Fingerprint credential={account.credential} />
              </TableCell>
              <TableCell label="Last used" className="whitespace-nowrap">
                <LastUsed at={account.credential.lastUsedAt} />
              </TableCell>
              <TableCell label="Status">
                <AccountStatus account={account} />
              </TableCell>
              {canChange && (
                <TableCell>
                  <div className="flex justify-end gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Rotate ${account.label}`}
                      onClick={() => {
                        onOpen({ dialog: 'rotate', account });
                      }}
                    >
                      Rotate
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive"
                      aria-label={`Remove ${account.label}`}
                      onClick={() => {
                        onOpen({ dialog: 'remove', account });
                      }}
                    >
                      Remove
                    </Button>
                  </div>
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function AccountStatus({ account: { status, rest } }: { account: HarnessAccountView }) {
  if (status === 'revoked') return <Badge variant="outline">Removed</Badge>;
  if (!rest) return <Badge variant="success">Active</Badge>;
  return (
    <div className="grid min-w-48 justify-items-start gap-1 @max-xl/table:min-w-0 @max-xl/table:justify-items-end">
      <Badge variant="warning">Resting</Badge>
      <span className="text-xs text-muted-foreground">
        {`Until ${formatDateTime(rest.until)}, because ${COOLING_REASONS[rest.reason]}. Pools skip it.`}
      </span>
    </div>
  );
}

function RemoveAccountDialog({ account, onClose }: { account: HarnessAccountView; onClose: () => void }) {
  const { slug } = useOrg();
  const remove = useRemoveHarnessAccount(slug);
  return (
    <ConfirmDialog
      title={`Remove ${account.label}?`}
      action="Remove"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        remove.mutate(account.id, {
          onSuccess: () => {
            toast({ variant: 'success', title: `${account.label} was removed` });
            onClose();
          },
        });
      }}
    >
      The stored credential is deleted for good. Sessions that use this account keep their conversation, but
      their next turn fails: they cannot change to another account. To replace a credential, rotate it
      instead.
    </ConfirmDialog>
  );
}
