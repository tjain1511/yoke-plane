import type { HarnessAccountView } from '@yoke/contracts';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Badge, Button, EmptyState, List, ListRow, PageHeader, Panel, Section, toast } from '@yoke/ui';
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
        action={accounts.data?.items.length === 0 ? undefined : add}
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
              <AccountList
                title="Yours"
                description="Only you can use these."
                empty="You have added no account of your own."
                accounts={items.filter(({ scope }) => scope === 'personal')}
                canChange
                onOpen={setOpen}
              />
              <AccountList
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

interface AccountListProps {
  title: string;
  description: string;
  empty: string;
  accounts: HarnessAccountView[];
  canChange: boolean;
  onOpen: (open: Open) => void;
}

function AccountList({ title, description, empty, accounts, canChange, onOpen }: AccountListProps) {
  return (
    <Section title={title} description={description}>
      {accounts.length === 0 ? (
        <Panel>
          <p className="text-sm text-muted-foreground">{empty}</p>
        </Panel>
      ) : (
        <List label={title}>
          {accounts.map((account) => (
            <AccountRow key={account.id} account={account} canChange={canChange} onOpen={onOpen} />
          ))}
        </List>
      )}
    </Section>
  );
}

function AccountRow({
  account,
  canChange,
  onOpen,
}: Pick<AccountListProps, 'canChange' | 'onOpen'> & { account: HarnessAccountView }) {
  const { label, harness, mode, credential, status, rest } = account;
  return (
    <ListRow
      headingAs="h3"
      title={label}
      status={
        status === 'revoked' ? (
          <Badge variant="outline">Removed</Badge>
        ) : rest ? (
          <Badge variant="warning">Resting</Badge>
        ) : (
          <Badge variant="success">Active</Badge>
        )
      }
      meta={[
        HARNESS_NAMES[harness],
        AUTH_MODE_NAMES[mode],
        <>
          Credential <Fingerprint credential={credential} />
        </>,
        <>
          Last used: <LastUsed at={credential.lastUsedAt} />
        </>,
        status !== 'revoked' &&
          rest &&
          `Until ${formatDateTime(rest.until)}, because ${COOLING_REASONS[rest.reason]}. Pools skip it.`,
      ]}
      actions={
        canChange && (
          <>
            <Button
              variant="outline"
              size="sm"
              aria-label={`Rotate ${label}`}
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
              aria-label={`Remove ${label}`}
              onClick={() => {
                onOpen({ dialog: 'remove', account });
              }}
            >
              Remove
            </Button>
          </>
        )
      }
    />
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
