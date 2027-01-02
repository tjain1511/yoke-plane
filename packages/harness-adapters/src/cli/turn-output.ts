import {
  ACTIVITY_OUTPUT_CHARS,
  type ActivityProgress,
  type ActivityStart,
  activityText,
  type AgentAnswers,
  type AgentChoice,
  type AgentQuestion,
  type Compaction,
  COMPACTION_SUMMARY_CHARS,
  type ConnectorsReported,
  type HarnessEvent,
  type HookRun,
  type LimitHit,
  type MachineServer,
  type PlanLimits,
  type TurnUsage,
} from '@yoke/contracts';
import type { TurnInput } from '../adapter.ts';
import type { TurnControl } from '../control.ts';
import { toolEffect } from '../tool-rules.ts';
import type { EventQueue } from './event-queue.ts';
import type { SecretFilter } from './redaction.ts';
import type { ActivityEnd } from './running-activities.ts';
import type { SkillReader } from './skills.ts';

export const DENIED_BY_POLICY = 'denied by policy';
export const DECLINED_BY_USER = 'declined by user';
export const NOT_IN_PLAN_MODE = 'not possible in plan mode, which only reads';
/** Whether a tool did not run because somebody or a rule said no. */
export const isToolDenial = (error: string | undefined): boolean =>
  error !== undefined && [DENIED_BY_POLICY, DECLINED_BY_USER, NOT_IN_PLAN_MODE].includes(error);
/** The gateway's name in a harness's configuration. */
export const GATEWAY = 'yoke';

export interface ToolCall {
  callId: string;
  server: string;
  tool: string;
  args: unknown;
  /** What people see instead of `tool`, when that would mislead them. Rules go by `tool`. */
  shownAs?: string;
  /** The activity whose agent calls it. Left out: the main agent. */
  activityId?: string;
}

export type ToolResult = { ok: true; text?: string } | { ok: false; error: string };

export type Verdict = { allow: true } | { allow: false; reason: string };

export type Outcome =
  | {
      ok: true;
      /** The last reply, if the CLI only reports it with the result. */
      finalText?: string;
    }
  | {
      ok: false;
      error: string;
      /** Set when a limit of the account ended the turn. */
      limit?: LimitHit;
    };

const shown = ({ shownAs, ...call }: ToolCall): Omit<ToolCall, 'shownAs'> => ({
  ...call,
  tool: shownAs ?? call.tool,
});

/**
 * Builds one turn's events with the rules every harness shares: which message is the final one, one
 * request and one completion per tool call, tool rules and approvals, and what was denied.
 */
export class TurnOutput {
  #turn: TurnInput;
  readonly #control: TurnControl;
  readonly #queue: EventQueue;
  readonly #secrets: SecretFilter;
  readonly #reads: (call: ToolCall) => boolean;
  readonly #skills: SkillReader | undefined;
  /** Skills that calls open, by the ID of the call. */
  readonly #opening = new Map<string, { skill: string; activityId?: string }>();
  readonly #used = new Set<string>();
  /** Tool calls by ID; true once completed. */
  readonly #calls = new Map<string, boolean>();
  readonly #refusals = new Map<string, { name: string; reason: string }>();
  /** The latest message. Whether it is final is only known when something follows it. */
  #lastMessage: string | undefined;
  #model: string | undefined;
  #usage: TurnUsage | undefined;
  /** The last reports, as text to compare with. */
  #limits = '';
  #soFar = '';
  /** Of the main agent since it last went on. */
  #messages = 0;
  #state: 'working' | 'waiting' = 'working';
  /** The last output of each activity. */
  readonly #outputs = new Map<string, string>();
  #approvals = 0;
  /** Calls that a hook of a plugin wants a person to be asked about. */
  readonly #askAbout = new Set<string>();

  constructor(
    turn: TurnInput,
    control: TurnControl,
    queue: EventQueue,
    secrets: SecretFilter,
    reads: (call: ToolCall) => boolean,
    skills?: SkillReader,
  ) {
    this.#turn = turn;
    this.#control = control;
    this.#queue = queue;
    this.#secrets = secrets;
    this.#reads = reads;
    this.#skills = skills;
  }

  /** The mode and the rules count from now on, for everything that runs in the turn. */
  choose(choice: AgentChoice): void {
    this.#turn = { ...this.#turn, ...choice };
  }

  session(harnessSessionId: string): void {
    if (harnessSessionId !== this.#turn.harnessSessionId) {
      this.#emit({ type: 'session.started', harnessSessionId });
    }
  }

  /** The model that answers, as the CLI names it. */
  model(name: string): void {
    if (name === '' || name === this.#model) return;
    this.#model = name;
    this.#emit({ type: 'model.reported', model: name.slice(0, 200) });
  }

  /** What the turn used, by model, as its closing event says it. Also counts when it fails. */
  usage(usage: TurnUsage): void {
    this.#usage = usage;
  }

  /** What it used until now, in case nobody hears how it ends. */
  usageSoFar(usage: TurnUsage): void {
    const text = JSON.stringify(usage);
    if (usage.length === 0 || text === this.#soFar) return;
    this.#soFar = text;
    this.#emit({ type: 'usage.reported', modelUsage: usage });
  }

  /** What the CLI says about the limits of the plan. */
  limits(limits: PlanLimits): void {
    const text = JSON.stringify(limits);
    if (limits.windows.length === 0 || text === this.#limits) return;
    this.#limits = text;
    this.#emit({ type: 'limits.reported', limits });
  }

  delta(text: string): void {
    this.#settleMessage(false);
    this.#streamDelta(this.#secrets.delta(text));
  }

  message(text: string): void {
    this.#settleMessage(false);
    this.#streamDelta(this.#secrets.flush());
    if (text) {
      this.#lastMessage = text;
      this.#messages++;
    }
  }

  toolRequested(call: ToolCall): void {
    if (this.#calls.has(call.callId)) return;
    // A subagent does not wait for the main agent to finish what it says.
    if (call.activityId === undefined) this.#settleMessage(false);
    this.#calls.set(call.callId, false);
    this.#emit({ type: 'tool.requested', ...shown(call) });
    const skill = this.#skills?.skillOf(call);
    if (skill === undefined) return;
    const { callId, activityId } = call;
    this.#opening.set(callId, { skill, ...(activityId !== undefined && { activityId }) });
  }

  toolCompleted(callId: string, result: ToolResult): void {
    if (this.#calls.get(callId) !== false) return;
    this.#calls.set(callId, true);
    const refusal = this.#refusals.get(callId);
    this.#emit({
      type: 'tool.completed',
      callId,
      ...(refusal && !result.ok ? { ok: false, error: refusal.reason } : result),
    });
    const opened = this.#opening.get(callId);
    if (!opened || !result.ok || this.#used.has(opened.skill)) return;
    this.#used.add(opened.skill);
    this.#emit({ type: 'skill.used', callId, ...opened });
  }

  /** The servers of the harness's own configuration, as they are now. */
  servers(servers: MachineServer[]): void {
    this.#emit({ type: 'servers.reported', servers });
  }

  /** Which connectors of the turn the harness cannot connect to. */
  connectors(missing: ConnectorsReported['missing']): void {
    this.#emit({ type: 'connectors.reported', missing });
  }

  commandUsed(command: string): void {
    this.#emit({ type: 'command.used', command });
  }

  /** The harness has shortened the conversation of the main agent. */
  compacted({ summary, ...compaction }: Compaction): void {
    this.#settleMessage(false);
    this.#streamDelta(this.#secrets.flush());
    const safe = summary === null ? null : this.#secrets.text(summary).slice(0, COMPACTION_SUMMARY_CHARS);
    this.#queue.push({ type: 'conversation.compacted', ...compaction, summary: safe });
  }

  /** A hook of a plugin ran, or tried to. */
  hookRan(run: HookRun): void {
    this.#emit({ type: 'hook.ran', ...run });
  }

  /** A person has to be asked about this call, also where a rule allows it. */
  askAbout(callId: string): void {
    this.#askAbout.add(callId);
  }

  /** Applies the mode and the tool rules, asking a person where they say so. Rejects if the turn is interrupted. */
  async authorize(call: ToolCall): Promise<Verdict> {
    this.toolRequested(call);
    const effect = toolEffect(this.#control.rulesNow(this.#turn.toolRules), call.server, call.tool);
    if (effect === 'deny') return this.refuse(call, DENIED_BY_POLICY);
    if (await this.#skills?.onlyReadsSkills(call)) return { allow: true };
    const planning = this.#turn.permissionMode === 'plan';
    if (planning && !this.#isDecided(call) && !this.#reads(call)) {
      return this.refuse(call, NOT_IN_PLAN_MODE);
    }
    if (effect === 'allow' && !this.#askAbout.has(call.callId)) return { allow: true };
    // A harness may ask again about the same call, for example to retry it.
    const approvalId = `${this.#turn.turnId}:${call.callId}:${String(++this.#approvals)}`;
    this.#emit({ type: 'approval.required', approvalId, ...shown(call) });
    const decision = await this.#control.waitForApproval(approvalId);
    return decision === 'allow' ? { allow: true } : this.refuse(call, DECLINED_BY_USER);
  }

  /** The rules for a connector know about plans already, and the gateway does. */
  #isDecided({ server }: ToolCall): boolean {
    return server === GATEWAY || (this.#turn.connectors ?? []).some(({ name }) => name === server);
  }

  /** The call wants answers of a person, and waits. Undefined: nobody gave any. Rejects like `authorize`. */
  async ask(call: ToolCall, questions: AgentQuestion[]): Promise<AgentAnswers | undefined> {
    this.toolRequested(call);
    const approvalId = `${this.#turn.turnId}:${call.callId}:${String(++this.#approvals)}`;
    this.#emit({ type: 'approval.required', approvalId, ...shown(call), questions });
    const { decision, answers = {} } = await this.#control.waitForAnswer(approvalId);
    return decision === 'allow' ? answers : undefined;
  }

  /** The agent asked, and the next message of a person is the answer. */
  questionAsked(callId: string, questions: AgentQuestion[], activityId?: string): void {
    if (activityId === undefined) this.#settleMessage(false);
    const by = activityId !== undefined && { activityId };
    this.#emit({ type: 'question.asked', callId, questions, ...by });
  }

  /** The main agent has a message that came while it worked. What it says from now on is also about that. */
  messageTaken(messageId: string): void {
    this.#settleMessage(false);
    this.#streamDelta(this.#secrets.flush());
    this.#queue.push({ type: 'message.taken', messageId });
  }

  refuse(call: Omit<ToolCall, 'args'>, reason: string): Verdict {
    this.#refusals.set(call.callId, { name: `${call.server}/${call.tool}`, reason });
    return { allow: false, reason };
  }

  get refusedAny(): boolean {
    return this.#refusals.size > 0;
  }

  activityStarted(start: ActivityStart): void {
    const safe = (text: string, field: 'title' | 'detail') => activityText(this.#secrets.text(text), field);
    const { title, detail } = start;
    this.#outputs.delete(start.id);
    this.#queue.push({
      type: 'activity.started',
      activity: {
        ...start,
        title: safe(title, 'title'),
        detail: detail === null ? null : safe(detail, 'detail'),
      },
    });
  }

  activityMessage(activityId: string, text: string): void {
    const safe = activityText(this.#secrets.text(text), 'text');
    if (safe) this.#queue.push({ type: 'activity.message', activityId, text: safe });
  }

  /** Takes more than it shows, and nothing when that is as before. */
  activityOutput(activityId: string, output: string): void {
    const tail = this.#secrets.text(output).slice(-ACTIVITY_OUTPUT_CHARS);
    if (tail === '' || this.#outputs.get(activityId) === tail) return;
    this.#outputs.set(activityId, tail);
    this.#queue.push({ type: 'activity.output', activityId, tail });
  }

  activityProgress(activityId: string, progress: ActivityProgress): void {
    this.#emit({ type: 'activity.progress', activityId, ...progress });
  }

  /** The end of an output, without secrets. Give it more than is wanted, or one at the cut stays in part. */
  safeTail(text: string, chars: number): string {
    return this.#secrets.text(text).slice(-chars);
  }

  activityEnded(activityId: string, { result, ...end }: ActivityEnd): void {
    const safe = result === null ? null : activityText(this.#secrets.text(result), 'text');
    this.#queue.push({ type: 'activity.ended', activityId, ...end, result: safe });
  }

  /** `stopped`: it has nothing to do because a person stopped it. */
  state(state: 'working' | 'waiting', stopped = false): void {
    if (state === this.#state) return;
    this.#state = state;
    if (state === 'working') this.#messages = 0;
    this.#emit({ type: 'agent.state', state, ...(stopped && { stopped }) });
  }

  /** What the main agent said last is an answer. It may still go on later, and answer again. */
  answer(finalText: string | undefined): void {
    if (this.#messages === 0 && finalText) this.message(finalText);
    this.#settleMessage(true);
    this.#streamDelta(this.#secrets.flush());
  }

  /** The closing event. Emits the last message first. */
  close(outcome: Outcome): HarnessEvent {
    if (outcome.ok) this.answer(outcome.finalText);
    this.#settleMessage(false);
    this.#streamDelta(this.#secrets.flush());
    const usage = this.#usage && { modelUsage: this.#usage };
    if (!outcome.ok) {
      const { error, limit } = outcome;
      return this.#secrets.event({ type: 'turn.failed', error, ...usage, ...(limit && { limit }) });
    }
    const denied = [...this.#refusals.values()].map(({ name }) => name);
    return this.#secrets.event({
      type: 'turn.completed',
      ok: true,
      denied,
      ...usage,
    });
  }

  #settleMessage(final: boolean): void {
    if (this.#lastMessage === undefined) return;
    this.#emit({ type: 'message.completed', text: this.#lastMessage, final });
    this.#lastMessage = undefined;
  }

  #streamDelta(text: string): void {
    if (text) this.#queue.push({ type: 'message.delta', text });
  }

  #emit(event: HarnessEvent): void {
    this.#queue.push(this.#secrets.event(event));
  }
}
