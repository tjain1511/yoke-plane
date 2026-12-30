import {
  appendAudit,
  appendEvent,
  type ApprovalRecord,
  expireOverdueApprovals,
  getCurrentMachine,
  getTurn,
  listOverdueApprovals,
  listPendingApprovals,
  notifyRuntimeControl,
  setTurnStatus,
  type TenantScope,
  type Trx,
  withTenant,
} from '@yoke/db';
import { isLiveMachine, nextTurnStatus } from '@yoke/domain';
import { approvalWait } from '../metrics.ts';
import { type ControllerDeps, secondsBetween } from './deps.ts';

/** Expires approvals nobody answered in time. They count as denied; the api tells the runtime. */
export async function expireApprovals(deps: ControllerDeps): Promise<void> {
  const now = deps.clock.now();
  const overdue = await listOverdueApprovals(deps.db, { now, limit: 500 });
  for (const organizationId of new Set(overdue.map((approval) => approval.organizationId))) {
    const tenant = { organizationId };
    try {
      await withTenant(deps.db, tenant, async (trx) => {
        for (const record of await expireOverdueApprovals(trx, tenant, now)) {
          await announceExpiry(trx, deps, tenant, record);
        }
      });
    } catch (error) {
      deps.log.error({ err: error, organizationId }, 'could not expire approvals');
    }
  }
}

async function announceExpiry(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  { approval, sessionId, requestedAt }: ApprovalRecord,
): Promise<void> {
  const waited = secondsBetween(requestedAt, deps.clock.now());
  approvalWait.observe({ outcome: 'expired' }, Math.max(0, waited));
  await appendEvent(trx, tenant, {
    sessionId,
    event: { v: 1, type: 'approval.resolved', turnId: approval.turnId, approval },
  });
  await appendAudit(trx, tenant, {
    at: deps.clock.now(),
    actorUserId: null,
    actorKind: 'system',
    action: 'approval.expired',
    targetType: 'approval',
    targetId: approval.id,
    outcome: 'denied',
    detail: { sessionId, turnId: approval.turnId, connector: approval.connector, tool: approval.tool },
  });
  await continueTurn(trx, deps, tenant, sessionId, approval.turnId);
  const machine = await getCurrentMachine(trx, tenant, sessionId);
  if (machine && isLiveMachine(machine.status)) await notifyRuntimeControl(trx, tenant, machine.id);
}

/** The turn goes on once none of its questions is open. */
async function continueTurn(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  sessionId: string,
  turnId: string,
): Promise<void> {
  const open = await listPendingApprovals(trx, tenant, sessionId);
  if (open.some(({ approval }) => approval.turnId === turnId)) return;
  const turn = await getTurn(trx, tenant, turnId);
  if (turn?.status !== 'awaiting_approval') return;
  const next = nextTurnStatus(turn.status, 'approval_resolved');
  if (!next.ok) throw new Error(next.error);
  await setTurnStatus(trx, tenant, { turnId, from: turn.status, to: next.value, now: deps.clock.now() });
}
