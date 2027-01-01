import type { InterruptReason, TurnStatus } from '@yoke/contracts';
import { appendEvent, setTurnStatus, type TenantScope, type Trx, type Turn } from '@yoke/db';
import { nextTurnStatus, type TurnEvent } from '@yoke/domain';
import { turnsGivenUp } from './metrics.ts';

/**
 * Moves a turn by the domain's rules and stores the result. Hold the session lock, so that the
 * status in `turn` is current. A move the rules forbid is a bug in the caller.
 */
export async function moveTurn(
  trx: Trx,
  tenant: TenantScope,
  turn: Pick<Turn, 'id' | 'status'>,
  event: TurnEvent,
  now: Date,
  extra: {
    generation?: number;
    error?: string;
    usage?: Record<string, number>;
    joinedTurnId?: string;
  } = {},
): Promise<TurnStatus> {
  const next = nextTurnStatus(turn.status, event);
  if (!next.ok) throw new Error(next.error);
  const moved = await setTurnStatus(trx, tenant, {
    turnId: turn.id,
    from: turn.status,
    to: next.value,
    now,
    ...extra,
  });
  if (!moved.ok) throw new Error(`turn ${turn.id} changed while its session was locked`);
  return next.value;
}

/** Ends a turn that cannot run. The error is shown to the user. */
export async function failTurn(
  trx: Trx,
  tenant: TenantScope,
  turn: Pick<Turn, 'id' | 'sessionId' | 'status'>,
  error: string,
  now: Date,
): Promise<void> {
  await moveTurn(trx, tenant, turn, 'failed', now, { error });
  turnsGivenUp.inc();
  await appendEvent(trx, tenant, {
    sessionId: turn.sessionId,
    event: { v: 1, type: 'turn.failed', turnId: turn.id, error },
  });
}

/** Drops a turn no runtime has seen. Streams learn of it as an interruption. */
export async function cancelQueuedTurn(
  trx: Trx,
  tenant: TenantScope,
  turn: Pick<Turn, 'id' | 'sessionId' | 'status'>,
  reason: InterruptReason,
  now: Date,
): Promise<TurnStatus> {
  const status = await moveTurn(trx, tenant, turn, 'cancelled', now);
  await appendEvent(trx, tenant, {
    sessionId: turn.sessionId,
    event: { v: 1, type: 'turn.interrupted', turnId: turn.id, reason },
  });
  return status;
}
