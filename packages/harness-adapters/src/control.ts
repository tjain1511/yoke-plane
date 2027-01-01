import type { ActivityOutput, AgentAnswers, AgentChoice, ToolRule } from '@yoke/contracts';
import type { TurnImage } from './adapter.ts';

export type ApprovalDecision = 'allow' | 'deny';
/** What became of something that a person was asked. `answers` when it was a question. */
export interface ApprovalAnswer {
  decision: ApprovalDecision;
  answers?: AgentAnswers | undefined;
}

/** One more message for a turn that runs. */
export interface LateMessage {
  id: string;
  text: string;
  images?: readonly TurnImage[];
  /** What the main agent uses from it on. Left out: as before. */
  choice?: AgentChoice;
}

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
  resolveApproval(approvalId: string, decision: ApprovalDecision, answers?: AgentAnswers): void;
  /** Caller side. Take the place of the rules for the same servers, until a message brings others. */
  changeRules(rules: readonly ToolRule[]): void;
  /** Adapter side. Those that count, of the rules that the turn has now. */
  rulesNow(rules: readonly ToolRule[]): readonly ToolRule[];
  /** Caller side. Safe to call more than once. */
  interrupt(): void;
  /** Caller side. Stops one activity of the turn, if it can be stopped. */
  stopActivity(activityId: string): void;
  /** Caller side. What an activity of the turn has written until now. Undefined: nothing is known of it. */
  readOutput(activityId: string, maxBytes: number): ActivityOutput | undefined;
  /**
   * Caller side. The main agent reads it in this turn, which says so with `message.taken`. A repeat is
   * ignored. Nothing happens in a harness without `BackgroundSupport.messages`.
   */
  sendMessage(message: LateMessage): void;
  /** Caller side. The same for one agent of the turn, if it takes messages. */
  messageActivity(activityId: string, message: LateMessage): void;
  /** Caller side. Stops the main agent and nothing else, if the harness can. Ends a turn without anything else. */
  pause(): void;
  /** Adapter side. Aborted once the turn is interrupted. */
  readonly signal: AbortSignal;
  /** Adapter side. Rejects with `TurnInterruptedError` if the turn is interrupted first. */
  waitForApproval(approvalId: string): Promise<ApprovalDecision>;
  /** Adapter side. The same, with what a person answered. */
  waitForAnswer(approvalId: string): Promise<ApprovalAnswer>;
  /** Adapter side. Called for what was asked for before, too. */
  onRequest(handler: ActivityRequests): void;
  /** Adapter side. The same for what is meant for an agent. */
  onMessage(handler: MessageRequests): void;
}

export interface MessageRequests {
  sendMessage(message: LateMessage): void;
  messageActivity(activityId: string, message: LateMessage): void;
  pause(): void;
}

export interface ActivityRequests {
  stopActivity(activityId: string): void;
  readOutput(activityId: string, maxBytes: number): ActivityOutput | undefined;
}

const without = (rules: readonly ToolRule[], others: readonly ToolRule[]): ToolRule[] =>
  rules.filter(({ server }) => !others.some((other) => other.server === server));

export function createTurnControl(): TurnControl {
  const abort = new AbortController();
  const decided = new Map<string, ApprovalAnswer>();
  const waiting = new Map<string, (answer: ApprovalAnswer) => void>();
  let changed: readonly ToolRule[] = [];
  /** The rules of the turn that they belong to. */
  let changedFor: readonly ToolRule[] | undefined;

  let handler: ActivityRequests | undefined;
  const stops: string[] = [];
  let messages: MessageRequests | undefined;
  const early: ((handler: MessageRequests) => void)[] = [];
  const known = new Set<string>();
  const toAgent = (ask: (handler: MessageRequests) => void) => {
    if (messages) ask(messages);
    else early.push(ask);
  };
  const isNew = ({ id }: LateMessage) => !known.has(id) && known.add(id);

  const waitForAnswer = (approvalId: string): Promise<ApprovalAnswer> =>
    new Promise((resolve, reject) => {
      const answer = decided.get(approvalId);
      if (abort.signal.aborted) {
        reject(new TurnInterruptedError());
      } else if (answer) {
        resolve(answer);
      } else {
        const onAbort = () => {
          waiting.delete(approvalId);
          reject(new TurnInterruptedError());
        };
        abort.signal.addEventListener('abort', onAbort, { once: true });
        waiting.set(approvalId, (given) => {
          abort.signal.removeEventListener('abort', onAbort);
          resolve(given);
        });
      }
    });

  return {
    signal: abort.signal,
    changeRules: (rules) => {
      changed = [...without(changed, rules), ...rules];
    },
    rulesNow: (rules) => {
      if (changedFor !== rules) changed = changedFor === undefined ? changed : [];
      changedFor = rules;
      return changed.length === 0 ? rules : [...without(rules, changed), ...changed];
    },
    interrupt: () => {
      abort.abort(new TurnInterruptedError());
    },
    stopActivity: (activityId) => {
      if (handler) handler.stopActivity(activityId);
      else stops.push(activityId);
    },
    readOutput: (activityId, maxBytes) => handler?.readOutput(activityId, maxBytes),
    onRequest: (added) => {
      handler = added;
      for (const activityId of stops.splice(0)) added.stopActivity(activityId);
    },
    sendMessage: (message) => {
      if (isNew(message)) {
        toAgent((to) => {
          to.sendMessage(message);
        });
      }
    },
    messageActivity: (activityId, message) => {
      if (isNew(message)) {
        toAgent((to) => {
          to.messageActivity(activityId, message);
        });
      }
    },
    pause: () => {
      toAgent((to) => {
        to.pause();
      });
    },
    onMessage: (added) => {
      messages = added;
      for (const ask of early.splice(0)) ask(added);
    },
    resolveApproval: (approvalId, decision, answers) => {
      if (decided.has(approvalId)) return;
      const answer = { decision, answers };
      decided.set(approvalId, answer);
      waiting.get(approvalId)?.(answer);
      waiting.delete(approvalId);
    },
    waitForAnswer,
    waitForApproval: async (approvalId) => (await waitForAnswer(approvalId)).decision,
  };
}
