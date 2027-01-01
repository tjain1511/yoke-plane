import type { ActivityOutput } from '@yoke/contracts';

export type ApprovalDecision = 'allow' | 'deny';

/** The error text of a turn that ended because it was interrupted. */
export const INTERRUPTED = 'interrupted';

export class TurnInterruptedError extends Error {
  override readonly name = 'TurnInterruptedError';
  constructor() {
    super(INTERRUPTED);
  }
}

/** Connects a running turn to whoever answers its approvals and may interrupt it. */
export interface TurnControl {
  /** Caller side. The first decision for an approval wins; repeats are ignored. */
  resolveApproval(approvalId: string, decision: ApprovalDecision): void;
  /** Caller side. Safe to call more than once. */
  interrupt(): void;
  /** Caller side. Stops one activity of the turn, if it can be stopped. */
  stopActivity(activityId: string): void;
  /** Caller side. What an activity of the turn has written until now. Undefined: nothing is known of it. */
  readOutput(activityId: string, maxBytes: number): ActivityOutput | undefined;
  /**
   * Caller side. Another turn waits: this one ends as soon as its agents are done, whatever else runs.
   * Safe to call more than once.
   */
  finishSoon(): void;
  /** Adapter side. Aborted once the turn is interrupted. */
  readonly signal: AbortSignal;
  /** Adapter side. Rejects with `TurnInterruptedError` if the turn is interrupted first. */
  waitForApproval(approvalId: string): Promise<ApprovalDecision>;
  /** Adapter side. Called for what was asked for before, too. */
  onRequest(handler: ActivityRequests): void;
}

export interface ActivityRequests {
  stopActivity(activityId: string): void;
  readOutput(activityId: string, maxBytes: number): ActivityOutput | undefined;
  finishSoon(): void;
}

export function createTurnControl(): TurnControl {
  const abort = new AbortController();
  const decided = new Map<string, ApprovalDecision>();
  const waiting = new Map<string, (decision: ApprovalDecision) => void>();

  let handler: ActivityRequests | undefined;
  let finishing = false;
  const stops: string[] = [];

  return {
    signal: abort.signal,
    interrupt: () => {
      abort.abort(new TurnInterruptedError());
    },
    stopActivity: (activityId) => {
      if (handler) handler.stopActivity(activityId);
      else stops.push(activityId);
    },
    readOutput: (activityId, maxBytes) => handler?.readOutput(activityId, maxBytes),
    finishSoon: () => {
      if (finishing) return;
      finishing = true;
      handler?.finishSoon();
    },
    onRequest: (added) => {
      handler = added;
      for (const activityId of stops.splice(0)) added.stopActivity(activityId);
      if (finishing) added.finishSoon();
    },
    resolveApproval: (approvalId, decision) => {
      if (decided.has(approvalId)) return;
      decided.set(approvalId, decision);
      waiting.get(approvalId)?.(decision);
      waiting.delete(approvalId);
    },
    waitForApproval: (approvalId) =>
      new Promise((resolve, reject) => {
        const decision = decided.get(approvalId);
        if (abort.signal.aborted) {
          reject(new TurnInterruptedError());
        } else if (decision) {
          resolve(decision);
        } else {
          const onAbort = () => {
            waiting.delete(approvalId);
            reject(new TurnInterruptedError());
          };
          abort.signal.addEventListener('abort', onAbort, { once: true });
          waiting.set(approvalId, (answer) => {
            abort.signal.removeEventListener('abort', onAbort);
            resolve(answer);
          });
        }
      }),
  };
}
