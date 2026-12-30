import type { AccountPoolView, PooledAccount } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import {
  Alert,
  Badge,
  type BadgeProps,
  Button,
  Card,
  CardContent,
  EmptyState,
  PageHeader,
  RelativeTime,
  toast,
} from '@yoke/ui';
import { Layers, Plus } from 'lucide-react';
import { useState } from 'react';
import { useAccountPools, useRemoveAccountPool } from '../../api/automation-queries.ts';
import { formatDateTime } from '../../lib/format.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { COOLING_REASONS, HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { AccountPoolDialog } from './account-pool-dialog.tsx';
import { canTakeSession, sessionsInUse } from './account-pools.ts';

type Open = { dialog: 'create' } | { dialog: 'edit' | 'remove'; pool: AccountPoolView };

export function AccountPoolsPage() {
  useDocumentTitle('Account pools');
  const { slug, access } = useOrg();
  const pools = useAccountPools(slug);
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => {
    setOpen(null);
  };
  const canManage = access.manageHarnessAccounts;
  const create = canManage && (
    <Button
      onClick={() => {
        setOpen({ dialog: 'create' });
      }}
    >
      <Plus aria-hidden />
      Create pool
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Account pools"
        description="Shared harness accounts that take turns. A session gets the account that waited longest, and keeps it."
        actions={create}
      />
      <Loaded query={pools} failure="The account pools could not be loaded">
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState
              headingAs="h2"
              icon={Layers}
              title="No account pool yet"
              description={
                canManage
                  ? 'Put several API keys of one harness into a pool, so that many sessions do not meet the limits of one key.'
                  : 'Administrators can put several shared API keys of one harness into a pool.'
              }
              action={create}
            />
          ) : (
            <ul aria-label="Account pools" className="grid gap-4">
              {items.map((pool) => (
                <PoolCard key={pool.id} pool={pool} canManage={canManage} onOpen={setOpen} />
              ))}
            </ul>
          )
        }
      </Loaded>
      {!canManage && (
        <p className="mt-4 text-sm text-muted-foreground">
          Administrators manage pools. You can choose one when you start a session.
        </p>
      )}
      {open?.dialog === 'create' && <AccountPoolDialog onClose={close} />}
      {open?.dialog === 'edit' && <AccountPoolDialog pool={open.pool} onClose={close} />}
      {open?.dialog === 'remove' && <RemoveDialog pool={open.pool} onClose={close} />}
    </>
  );
}

function PoolCard({
  pool,
  canManage,
  onOpen,
}: {
  pool: AccountPoolView;
  canManage: boolean;
  onOpen: (open: Open) => void;
}) {
  const { slug } = useOrg();
  const { name, harness, accounts, maxSessionsPerAccount } = pool;
  return (
    <li>
      <Card>
        <CardContent className="grid grid-cols-1 gap-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="min-w-0 text-base font-semibold wrap-anywhere">{name}</h2>
            <Badge variant="outline">{HARNESS_NAMES[harness]}</Badge>
            {canManage && (
              <div className="flex gap-2 sm:ml-auto">
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Edit ${name}`}
                  onClick={() => {
                    onOpen({ dialog: 'edit', pool });
                  }}
                >
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                  aria-label={`Remove ${name}`}
                  onClick={() => {
                    onOpen({ dialog: 'remove', pool });
                  }}
                >
                  Remove
                </Button>
              </div>
            )}
          </div>
          {!canTakeSession(pool) && (
            <Alert variant="warning" title="No session can start with this pool now">
              {accounts.length === 0 ? (
                <>
                  It has no accounts.
                  {canManage && (
                    <>
                      {' '}
                      Edit it to add shared{' '}
                      <Link
                        to="/o/$orgSlug/settings/harness-accounts"
                        params={{ orgSlug: slug }}
                        className="rounded-sm text-foreground underline underline-offset-4"
                      >
                        harness accounts
                      </Link>
                      .
                    </>
                  )}
                </>
              ) : (
                'None of its accounts is ready. Sessions are refused until one is; no other account is used instead.'
              )}
            </Alert>
          )}
          {accounts.length > 0 && (
            <ul
              aria-label={`Accounts of ${name}`}
              className="divide-y divide-border rounded-lg border border-border"
            >
              {accounts.map((account) => (
                <AccountRow key={account.id} account={account} limit={maxSessionsPerAccount} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </li>
  );
}

const STATUS: Record<PooledAccount['status'], { label: string; variant: BadgeProps['variant'] }> = {
  ready: { label: 'Ready', variant: 'success' },
  busy: { label: 'At its limit', variant: 'info' },
  cooling: { label: 'Resting', variant: 'warning' },
  revoked: { label: 'Removed', variant: 'outline' },
};

function AccountRow({ account, limit }: { account: PooledAccount; limit: number }) {
  const { label, status, coolingUntil, coolingReason, lastAssignedAt } = account;
  return (
    <li className="grid gap-x-4 gap-y-1.5 px-4 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div className="grid min-w-0 gap-1">
        <span className="font-medium wrap-anywhere">{label}</span>
        <span className="text-xs text-muted-foreground">
          {status === 'cooling' && coolingUntil !== null && (
            <>
              {`Resting until ${formatDateTime(coolingUntil)}`}
              {coolingReason && `, because ${COOLING_REASONS[coolingReason]}`}.{' '}
            </>
          )}
          {status === 'revoked' && 'The account was removed. Take it out of the pool. '}
          {lastAssignedAt === null ? (
            'Not given to a session yet.'
          ) : (
            <>
              Last given to a session <RelativeTime value={lastAssignedAt} />.
            </>
          )}
        </span>
      </div>
      <div className="flex items-center gap-3 sm:justify-end">
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {sessionsInUse(account, limit)} sessions in use
        </span>
        <Badge variant={STATUS[status].variant}>{STATUS[status].label}</Badge>
      </div>
    </li>
  );
}

function RemoveDialog({ pool: { id, name }, onClose }: { pool: AccountPoolView; onClose: () => void }) {
  const { slug } = useOrg();
  const remove = useRemoveAccountPool(slug, id);
  return (
    <ConfirmDialog
      title={`Remove ${name}?`}
      action="Remove"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        remove.mutate(undefined, {
          onSuccess: () => {
            toast({ variant: 'success', title: `${name} was removed` });
            onClose();
          },
        });
      }}
    >
      Its sessions keep their accounts, and the accounts themselves stay. Webhooks that use this pool are
      refused until you give them another account.
    </ConfirmDialog>
  );
}
