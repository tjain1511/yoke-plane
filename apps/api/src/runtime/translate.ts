import {
  type ActivityHarnessEvent,
  type AgentQuestion,
  type ConnectorsReported,
  type LimitHit,
  type MachineServer,
  type PackagesReported,
  type PlanLimits,
  type RepositoryEvent,
  type StoredSessionEvent,
  TURN_INTERRUPTED_ERROR,
  type TurnEvent,
  type TurnUsage,
} from '@yoke/contracts';
import { classifyAccountFailure, describeLimitHit } from '@yoke/domain';

type TurnEnd = Extract<StoredSessionEvent, { type: 'turn.completed' | 'turn.failed' | 'turn.interrupted' }>;

/** What one harness event means for the platform. `ingest.ts` carries it out. */
export type Translation =
  /** Goes to the session's stream as it is. */
  | { kind: 'relay'; event: StoredSessionEvent }
  /** Remember the harness's own session, to continue it on the same machine. */
  | { kind: 'harness_session'; harnessSessionId: string }
  /** Remember which model answers the turn. */
  | { kind: 'model'; model: string }
  /** Remember how much of its plan the account has used. */
  | { kind: 'limits'; limits: PlanLimits }
  /** Remember what became of the session's repository. */
  | { kind: 'repository'; event: RepositoryEvent }
  /** Remember which skills and plugins the machine could not get. */
  | { kind: 'packages'; missing: PackagesReported['missing'] }
  /** Remember which connectors the harness could not connect to. */
  | { kind: 'connectors'; missing: ConnectorsReported['missing'] }
  /** Remember how the MCP servers of the harness's own configuration are. */
  | { kind: 'servers'; servers: MachineServer[] }
  /** An activity started, got on or ended. What it is now depends on what it was. */
  | {
      kind: 'activity';
      event: Extract<
        ActivityHarnessEvent,
        { type: 'activity.started' | 'activity.progress' | 'activity.ended' }
      >;
    }
  /** Remember whether the main agent waits for what it left running. */
  | { kind: 'state'; state: 'working' | 'waiting'; stopped: boolean }
  /** The agent has a message that waited for a turn of its own. */
  | { kind: 'taken'; messageId: string }
  /** An answer of the main agent: becomes a message of the conversation. */
  | { kind: 'answer'; body: string }
  /** Becomes an approval for the user to answer. */
  | {
      kind: 'approval';
      harnessApprovalId: string;
      callId: string;
      connector: string;
      tool: string;
      arguments: unknown;
      activityId?: string;
      questions?: AgentQuestion[];
    }
  /** The last event of a turn. */
  | {
      kind: 'end';
      outcome: 'completed' | 'failed' | 'interrupted';
      event: TurnEnd;
      error?: string;
      /** Set when a limit of the account ended it. */
      limit?: LimitHit;
      modelUsage?: TurnUsage;
      /** From a runtime of before `modelUsage`. */
      usage?: Record<string, number>;
    };

/**
 * Pure: the whole mapping from the harness vocabulary to the platform's. `userInterrupted` says that a
 * user asked for this turn to stop, which the harness does not report.
 */
export function translate(turnId: string, event: TurnEvent, userInterrupted = false): Translation {
  const base = { v: 1, turnId } as const;
  switch (event.type) {
    case 'session.started':
      return { kind: 'harness_session', harnessSessionId: event.harnessSessionId };
    case 'model.reported':
      return { kind: 'model', model: event.model };
    case 'usage.reported':
      return { kind: 'relay', event: { ...base, type: 'turn.usage', modelUsage: event.modelUsage } };
    case 'limits.reported':
      return { kind: 'limits', limits: event.limits };
    case 'repository.cloning':
    case 'repository.clone_progress':
    case 'repository.cloned':
    case 'repository.clone_failed':
    case 'repository.moved':
    case 'repository.changes':
      return { kind: 'repository', event };
    case 'packages.reported':
      return { kind: 'packages', missing: event.missing };
    case 'connectors.reported':
      return { kind: 'connectors', missing: event.missing };
    case 'servers.reported':
      return { kind: 'servers', servers: event.servers };
    case 'activity.started':
    case 'activity.progress':
    case 'activity.ended':
      return { kind: 'activity', event };
    case 'activity.message': {
      const { type, activityId, text } = event;
      return { kind: 'relay', event: { ...base, type, activityId, text } };
    }
    case 'activity.output': {
      const { type, activityId, tail } = event;
      return { kind: 'relay', event: { ...base, type, activityId, tail } };
    }
    case 'agent.state':
      return { kind: 'state', state: event.state, stopped: event.stopped ?? false };
    case 'message.taken':
      return { kind: 'taken', messageId: event.messageId };
    case 'question.asked': {
      const { type, callId, questions } = event;
      return { kind: 'relay', event: { ...base, type, callId, questions, ...byActivity(event) } };
    }
    case 'conversation.compacted': {
      const { type, trigger, summary, tokensBefore, tokensAfter } = event;
      return { kind: 'relay', event: { ...base, type, trigger, summary, tokensBefore, tokensAfter } };
    }
    case 'message.delta':
      return { kind: 'relay', event: { ...base, type: 'message.delta', text: event.text } };
    case 'message.completed':
      // An interim message was already streamed as deltas; separate it from what follows.
      return event.final
        ? { kind: 'answer', body: event.text }
        : { kind: 'relay', event: { ...base, type: 'message.delta', text: '\n\n' } };
    case 'tool.requested':
      return {
        kind: 'relay',
        event: {
          ...base,
          type: 'tool.requested',
          callId: event.callId,
          connector: event.server,
          tool: event.tool,
          arguments: event.args,
          ...byActivity(event),
        },
      };
    case 'tool.completed':
      return {
        kind: 'relay',
        event: {
          ...base,
          type: 'tool.completed',
          callId: event.callId,
          ok: event.ok,
          ...(event.text !== undefined && { text: event.text }),
          ...(event.error !== undefined && { error: event.error }),
        },
      };
    case 'skill.used': {
      const { type, skill, callId } = event;
      return { kind: 'relay', event: { ...base, type, skill, callId, ...byActivity(event) } };
    }
    case 'command.used':
      return { kind: 'relay', event: { ...base, type: event.type, command: event.command } };
    case 'hook.ran':
      return { kind: 'relay', event: { ...base, ...event } };
    case 'approval.required':
      return {
        kind: 'approval',
        harnessApprovalId: event.approvalId,
        callId: event.callId,
        connector: event.server,
        tool: event.tool,
        arguments: event.args,
        ...byActivity(event),
        ...(event.questions && { questions: event.questions }),
      };
    case 'turn.completed': {
      const used = { ...usageOf(event), ...(event.usage && { usage: event.usage }) };
      if (event.ok) {
        const completed = { ...base, type: 'turn.completed', denied: event.denied } as const;
        return { kind: 'end', outcome: 'completed', event: completed, ...used };
      }
      return { ...failure(turnId, 'the harness reported that the turn did not succeed'), ...used };
    }
    case 'turn.failed':
      return event.error === TURN_INTERRUPTED_ERROR
        ? {
            kind: 'end',
            outcome: 'interrupted',
            event: { ...base, type: 'turn.interrupted', ...(userInterrupted && { reason: 'user' }) },
            ...usageOf(event),
          }
        : { ...failure(turnId, event.error, event.limit), ...usageOf(event) };
  }
}

const byActivity = ({ activityId }: { activityId?: string | undefined }) =>
  activityId !== undefined && { activityId };

const usageOf = ({ modelUsage }: { modelUsage?: TurnUsage | undefined }) => modelUsage && { modelUsage };

const UNKNOWN_LIMIT: LimitHit = { window: null, minutes: null, resetsAt: null };

/** An error that speaks of a limit counts as one, also when the harness does not single it out. */
function failure(
  turnId: string,
  error: string,
  reported?: LimitHit,
): Extract<Translation, { kind: 'end' }> & { outcome: 'failed' } {
  const limit = reported ?? (classifyAccountFailure(error) === 'rate_limit' ? UNKNOWN_LIMIT : undefined);
  const text = limit ? `${describeLimitHit(limit)}\n\n${error}` : error;
  const found = limit && { limit };
  const event = { v: 1, turnId, type: 'turn.failed', error: text, ...found } as const;
  return { kind: 'end', outcome: 'failed', event, error: text, ...found };
}
