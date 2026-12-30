import type { AuditEntry } from '@yoke/contracts';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId, toJson } from '../values.ts';
import { listUserRefs } from './members.ts';
import { idCursor, type Page } from './page.ts';

export type NewAuditEntry = Omit<AuditEntry, 'id' | 'at' | 'actor'> & { at: Date };

/** `detail` must never contain a secret. */
export async function appendAudit(trx: Trx, tenant: TenantScope, entry: NewAuditEntry): Promise<void> {
  await trx
    .insertInto('audit_log')
    .values({
      id: newId(),
      organization_id: tenant.organizationId,
      at: entry.at,
      actor_user_id: entry.actorUserId,
      actor_kind: entry.actorKind,
      action: entry.action,
      target_type: entry.targetType,
      target_id: entry.targetId,
      outcome: entry.outcome,
      detail: toJson(entry.detail),
    })
    .execute();
}

/** Newest first. IDs sort by creation time, so the last ID of a page is its cursor. */
export async function listAudit(
  trx: Trx,
  tenant: TenantScope,
  query: { cursor?: string; limit: number },
): Promise<Page<AuditEntry>> {
  let select = trx.selectFrom('audit_log').selectAll().where('organization_id', '=', tenant.organizationId);
  if (query.cursor !== undefined) select = select.where('id', '<', idCursor(query.cursor));
  const rows = await select
    .orderBy('id', 'desc')
    .limit(query.limit + 1)
    .execute();
  const shown = rows.slice(0, query.limit);
  const users = await listUserRefs(
    trx,
    tenant,
    shown.flatMap((row) => row.actor_user_id ?? []),
  );
  const items = shown.map((row) => ({
    id: row.id,
    at: row.at.toISOString(),
    actorUserId: row.actor_user_id,
    actor: users.get(row.actor_user_id ?? '') ?? null,
    actorKind: row.actor_kind,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    outcome: row.outcome,
    detail: row.detail,
  }));
  return { items, nextCursor: rows.length > items.length ? (items.at(-1)?.id ?? null) : null };
}
