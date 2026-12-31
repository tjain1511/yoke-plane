import { appendAudit, type Db, type TenantScope, type Trx, withTenant } from '@yoke/db';
import type { Clock } from '@yoke/domain';
import type { AuditEntry } from '@yoke/contracts';

/** What acts in a user's place. */
export interface ActingFor {
  kind: 'api_token' | 'webhook';
  id: string;
}

export interface UserAction extends TenantScope {
  userId: string;
  via?: ActingFor;
  action: string;
  target: { type: string; id: string | null };
  outcome?: AuditEntry['outcome'];
  /** Identifiers and choices only, never a token or message text. */
  detail?: Record<string, unknown>;
}

/** Of a SHA-256: enough to compare by, and too short to look like a token in the audit log. */
export const shortHash = (hash: string): string => hash.slice(0, 32);

/** Records what a user did, themselves or through a token or webhook, in the transaction that does it. */
export function appendUserAction(trx: Trx, action: UserAction, at: Date): Promise<void> {
  return appendAudit(trx, action, {
    at,
    actorUserId: action.userId,
    actorKind: action.via?.kind ?? 'user',
    action: action.action,
    targetType: action.target.type,
    targetId: action.target.id,
    outcome: action.outcome ?? 'ok',
    detail: {
      ...action.detail,
      ...(action.via && { [action.via.kind === 'webhook' ? 'webhookId' : 'tokenId']: action.via.id }),
    },
  });
}

/** `appendUserAction` in its own transaction, for actions outside any tenant's and for refusals. */
export const auditUserAction = (db: Db, clock: Clock, action: UserAction): Promise<void> =>
  withTenant(db, action, (trx) => appendUserAction(trx, action, clock.now()));
