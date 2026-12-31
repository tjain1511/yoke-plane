import type { AuditEntry } from '@yoke/contracts';
import {
  Avatar,
  Badge,
  type BadgeProps,
  EmptyState,
  ErrorState,
  IconButton,
  JsonView,
  PageHeader,
  Pagination,
  RelativeTime,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@yoke/ui';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Fragment, useId, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useAudit } from '../../api/queries.ts';
import { shortId } from '../../lib/format.ts';
import { useCursorPages } from '../../lib/use-cursor-pages.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';

const OUTCOMES: Record<AuditEntry['outcome'], { label: string; variant: BadgeProps['variant'] }> = {
  ok: { label: 'OK', variant: 'success' },
  denied: { label: 'Denied', variant: 'warning' },
  failed: { label: 'Failed', variant: 'destructive' },
};

const ACTOR_KINDS: Record<AuditEntry['actorKind'], string> = {
  user: 'User',
  system: 'System',
  runtime: 'Runtime',
  api_token: 'API token',
  webhook: 'Webhook',
};

export function AuditPage() {
  useDocumentTitle('Audit log');
  const { access } = useOrg();
  if (!access.readAudit) return <NoPermission need="the admin role to read the audit log" />;
  return (
    <>
      <PageHeader title="Audit log" description="Who did what in this organization, newest first." />
      <AuditLog />
    </>
  );
}

function AuditLog() {
  const { slug } = useOrg();
  const { cursor, pageNumber, controls } = useCursorPages();
  const audit = useAudit(slug, cursor);

  if (audit.isPending) return <AuditSkeleton />;
  if (audit.isError) {
    return (
      <ErrorState
        headingAs="h2"
        title="The audit log could not be loaded"
        message={errorMessage(audit.error)}
        retrying={audit.isFetching}
        onRetry={() => {
          void audit.refetch();
        }}
      />
    );
  }
  if (audit.data.items.length === 0 && pageNumber === 1) {
    return (
      <EmptyState
        headingAs="h2"
        brand
        title="Nothing recorded yet"
        description="Sign-ins, approvals, machine changes and denials appear here."
      />
    );
  }
  return (
    <div className="grid gap-4">
      <Table label="Audit log">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">
              <span className="sr-only">Detail</span>
            </TableHead>
            <TableHead scope="col">Time</TableHead>
            <TableHead scope="col">Actor</TableHead>
            <TableHead scope="col">Action</TableHead>
            <TableHead scope="col">Target</TableHead>
            <TableHead scope="col">Outcome</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {audit.data.items.map((entry) => (
            <AuditRow key={entry.id} entry={entry} />
          ))}
        </TableBody>
      </Table>
      <Pagination label="Audit pages" {...controls(audit.data.nextCursor)}>
        Page {pageNumber}
      </Pagination>
    </div>
  );
}

function AuditRow({ entry }: { entry: AuditEntry }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const outcome = OUTCOMES[entry.outcome];
  return (
    <Fragment>
      <TableRow>
        <TableCell className="w-0 py-1 pr-0 pl-2 @max-xl/table:absolute @max-xl/table:top-1 @max-xl/table:right-1">
          <IconButton
            label={`Detail of ${entry.action}`}
            aria-expanded={open}
            aria-controls={detailId}
            onClick={() => {
              setOpen(!open);
            }}
          >
            {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
          </IconButton>
        </TableCell>
        <TableCell label="Time" className="whitespace-nowrap text-muted-foreground">
          <RelativeTime value={entry.at} />
        </TableCell>
        <TableCell label="Actor" className="whitespace-nowrap">
          <Actor entry={entry} />
        </TableCell>
        <TableCell className="font-mono text-xs @max-xl/table:-order-1 @max-xl/table:min-h-6 @max-xl/table:pr-10 @max-xl/table:font-medium">
          {entry.action}
        </TableCell>
        <TableCell label="Target" className="whitespace-nowrap">
          {entry.targetType}
          {entry.targetId && (
            <span className="ml-1.5 font-mono text-xs text-muted-foreground" title={entry.targetId}>
              {shortId(entry.targetId)}
            </span>
          )}
        </TableCell>
        <TableCell label="Outcome">
          <Badge variant={outcome.variant}>{outcome.label}</Badge>
        </TableCell>
      </TableRow>
      <tr id={detailId} hidden={!open} className="border-b border-border bg-muted/30 @max-xl/table:block">
        <td colSpan={6} className="p-3 @max-xl/table:block">
          {open && (
            <JsonView
              title="Detail"
              openDepth={2}
              value={{ at: entry.at, targetId: entry.targetId, ...entry.detail }}
            />
          )}
        </td>
      </tr>
    </Fragment>
  );
}

function Actor({ entry: { actor, actorKind, actorUserId } }: { entry: AuditEntry }) {
  const { me } = useOrg();
  if (!actor) {
    // A user without a name has left the organization.
    return actorUserId ? `Former member ${shortId(actorUserId)}` : ACTOR_KINDS[actorKind];
  }
  return (
    <span className="flex items-center gap-2" title={actor.email}>
      <Avatar decorative size="sm" name={actor.displayName} />
      {actor.id === me.user.id ? 'You' : actor.displayName}
      {actorKind !== 'user' && <span className="text-muted-foreground">({ACTOR_KINDS[actorKind]})</span>}
    </span>
  );
}

function AuditSkeleton() {
  return (
    <div role="status" aria-busy="true" className="grid gap-3 rounded-xl border border-border p-4">
      <span className="sr-only">Loading the audit log</span>
      {Array.from({ length: 8 }, (_, index) => (
        <Skeleton key={index} className="h-6 w-full" />
      ))}
    </div>
  );
}
