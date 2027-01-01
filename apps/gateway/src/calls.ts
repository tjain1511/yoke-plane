import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { appendAudit, appendEvent, type Trx, withTenant } from '@yoke/db';
import { SecretUnavailableError } from '@yoke/secrets';
import { type Caller, type CallDecision, decideCall, inLogs, mayUseConnectors } from './access.ts';
import { askApproval, lockStartedTurn, waitForAnswer } from './approvals.ts';
import { discoverTools, resolveTarget } from './catalogue.ts';
import type { Gateway } from './dependencies.ts';
import { type ExpiredGrant, refusedGrant, renewGrant } from './renewal.ts';
import { type CallOutcome, calls } from './metrics.ts';
import { UpstreamError } from './upstream/errors.ts';
import type { UpstreamTarget } from './upstream/pool.ts';

export interface ToolCall {
  /** The name the agent used. */
  name: string;
  args: Record<string, unknown> | undefined;
}

/** An error the agent can read and act on, as opposed to a failed request. */
export const toolError = (text: string): CallToolResult => ({
  content: [{ type: 'text', text }],
  isError: true,
});

const turnOver = (): Ended => ({
  result: toolError('The turn has ended, so the tool was not run.'),
  outcome: 'refused',
});

type Refusal = Extract<CallDecision, { kind: 'refuse' }>;
/** What the agent is told, and what that was. */
interface Ended {
  result: CallToolResult;
  outcome: CallOutcome;
}
type Decided = { target: UpstreamTarget; tool: string } | Ended;
type Next = Decided | { ask: string } | { discover: string } | { renew: ExpiredGrant };

/** What happened so far for one call. */
interface Known {
  /** The user allowed this call. */
  approvalId?: string;
  /** The connector was asked for its tools just now. */
  discovered?: boolean;
  /** The sign-in was renewed just now, or could not be for a reason that may pass. */
  renewal?: { problem?: string };
}

/**
 * One call of a tool: decide, ask when the policy says so, decide again, and only then use the
 * credential. Never throws for anything the connector or the policy does.
 *
 * The harness reports the call itself. The gateway adds only what the harness cannot know:
 * `connector.denied` when it refuses a call, and the events of its own approvals.
 */
export async function callTool(
  gateway: Gateway,
  caller: Caller,
  call: ToolCall,
  signal: AbortSignal,
): Promise<CallToolResult> {
  const startedAt = performance.now();
  let outcome: CallOutcome = 'internal_error';
  try {
    const ended = await runCall(gateway, caller, call, signal);
    outcome = ended.outcome;
    return ended.result;
  } finally {
    calls.observe({ outcome }, (performance.now() - startedAt) / 1000);
  }
}

async function runCall(
  gateway: Gateway,
  caller: Caller,
  call: ToolCall,
  signal: AbortSignal,
): Promise<Ended> {
  const { clock, config, pool, log } = gateway;
  const known: Known = {};
  const next = await settle(gateway, caller, call, known, signal);
  if ('result' in next) return next;
  if (signal.aborted) return { result: toolError('The call was cancelled.'), outcome: 'cancelled' };

  const about = { ...inLogs(caller), connectorId: next.target.connector.id, tool: next.tool };
  const startedAt = clock.now().getTime();
  const run = ({ target, tool }: Extract<Decided, { tool: string }>) =>
    pool.callTool(target, { name: tool, args: call.args }, signal);
  const report = (result: CallToolResult): Ended => {
    const durationMs = clock.now().getTime() - startedAt;
    log.info({ ...about, durationMs, isError: result.isError === true }, 'connector called');
    return { result, outcome: result.isError === true ? 'tool_error' : 'ok' };
  };
  try {
    try {
      return report(await run(next));
    } catch (error) {
      const expired = known.renewal ? undefined : refusedGrant(next.target, error);
      if (!expired) throw error;
      // Refused before it ran, so it may be sent again with a new token.
      known.renewal = await renewGrant(gateway, caller, expired);
      const again = await settle(gateway, caller, call, known, signal);
      if ('result' in again) return again;
      return report(await run(again));
    }
  } catch (error) {
    if (!(error instanceof UpstreamError)) throw error;
    log.warn({ ...about, problem: error.message }, 'connector call failed');
    const limit = `${String(config.YOKE_CONNECTOR_CALL_TIMEOUT_SECONDS)} seconds`;
    const hint = error.message.endsWith('in time') ? ` (${limit}). It may still have run` : '';
    const result = toolError(`The tool call failed: ${error.message}${hint}.`);
    return { result, outcome: hasEnded(signal) ? 'cancelled' : 'failed' };
  }
}

/** Asked anew each time: the harness can give up during any wait. */
const hasEnded = (signal: AbortSignal): boolean => signal.aborted;

/** Decides until the call can run or cannot, and does in between what a decision asks for. */
async function settle(
  gateway: Gateway,
  caller: Caller,
  call: ToolCall,
  known: Known,
  signal: AbortSignal,
): Promise<Decided> {
  const { db } = gateway;
  for (;;) {
    const next = await withTenant(db, caller, (trx) => decide(gateway, trx, caller, call, known));
    if ('discover' in next) {
      const { organizationId, userId } = caller;
      await discoverTools(gateway, { organizationId, userId, connectorId: next.discover });
      known.discovered = true;
    } else if ('renew' in next) {
      known.renewal = await renewGrant(gateway, caller, next.renew);
    } else if ('ask' in next) {
      const outcome = await waitForAnswer(gateway, caller, next.ask, signal);
      if (outcome === 'denied') {
        return { result: toolError('The user declined this tool call.'), outcome: 'declined' };
      }
      if (outcome === 'expired') {
        const result = toolError('Nobody approved this tool call in time.');
        return { result, outcome: signal.aborted ? 'cancelled' : 'expired' };
      }
      // The answer took a while: the rights, the grant, the policy or the credential may be gone.
      if (!(await mayUseConnectors(db, caller))) {
        return { result: toolError('Your access to connectors has ended.'), outcome: 'refused' };
      }
      known.approvalId = next.ask;
      known.discovered = true;
    } else return next;
  }
}

async function decide(
  gateway: Gateway,
  trx: Trx,
  caller: Caller,
  call: ToolCall,
  { approvalId, discovered, renewal }: Known,
): Promise<Next> {
  const { clock, config } = gateway;
  const now = clock.now();
  const decision = await decideCall(trx, caller, call.name, { stdio: config.YOKE_ALLOW_STDIO_CONNECTORS });
  if (decision.kind === 'refuse') return refuse(trx, caller, decision, now);
  if (decision.kind === 'discover') {
    const { connector, tool } = decision;
    if (!discovered) return { discover: connector.id };
    const reason = connector.refreshProblem ?? 'the connector did not list its tools';
    const refusal = { connector: connector.name, tool, code: 'upstream_error', reason } as const;
    return refuse(trx, caller, { kind: 'refuse', ...refusal }, now);
  }

  const { connector, tool, credential } = decision;
  if (decision.kind === 'ask' && approvalId === undefined) {
    const question = {
      ...{ connector: connector.name, tool, args: call.args ?? {} },
      ...(decision.rememberable && { rememberConnectorId: connector.id }),
    };
    const record = await askApproval(trx, caller, question, now);
    return record ? { ask: record.approval.id } : turnOver();
  }
  if (!(await lockStartedTurn(trx, caller, now))) return turnOver();

  if (renewal?.problem !== undefined) {
    const refusal = {
      connector: connector.name,
      tool,
      code: 'upstream_error',
      reason: renewal.problem,
    } as const;
    return refuse(trx, caller, { kind: 'refuse', ...refusal }, now);
  }

  const { sessionId, turnId, userId } = caller;
  const target = await resolveTarget(gateway, trx, caller, {
    connector,
    userId,
    credential,
    purpose: 'connector_call',
    context: { sessionId, turnId },
    renewed: renewal !== undefined,
  });
  if ('renew' in target) return target;
  if (target instanceof SecretUnavailableError) {
    const reason = 'the stored credential cannot be read; it has to be added again';
    const refusal = { connector: connector.name, tool, code: 'credential_unreadable', reason } as const;
    return refuse(trx, caller, { kind: 'refuse', ...refusal }, now);
  }
  // Written before the call, so that there is a record even if the gateway stops in the middle.
  await appendAudit(trx, caller, {
    at: now,
    actorUserId: userId,
    actorKind: 'runtime',
    action: 'connector.call',
    targetType: 'connector',
    targetId: connector.id,
    outcome: 'ok',
    detail: { sessionId, turnId, connector: connector.name, tool, approvalId: approvalId ?? null },
  });
  return { target, tool };
}

/** The harness does not show why a call was refused, so the session's stream does. */
async function refuse(trx: Trx, caller: Caller, refusal: Refusal, now: Date): Promise<Next> {
  const { connector, tool, code, reason } = refusal;
  const { sessionId, turnId } = caller;
  if (!(await lockStartedTurn(trx, caller, now))) return turnOver();
  await appendEvent(trx, caller, {
    sessionId,
    event: { v: 1, type: 'connector.denied', turnId, connector, tool, reason, code },
  });
  await appendAudit(trx, caller, {
    at: now,
    actorUserId: caller.userId,
    actorKind: 'runtime',
    action: 'connector.denied',
    targetType: 'session',
    targetId: sessionId,
    outcome: 'denied',
    detail: { turnId, connector, tool, code, reason },
  });
  return { result: toolError(`The tool was not run: ${reason}.`), outcome: 'refused' };
}
