import { z } from 'zod';
import { Id, Timestamp } from './common.ts';

/** What an agent can have running next to what it does itself. */
export const ActivityKind = z.enum([
  /** Another agent that it started, whether it waits for it or goes on meanwhile. */
  'subagent',
  /** A command that goes on while the agent does something else, or after it answered. */
  'background_command',
  /** Something else that the harness says is running. */
  'other',
]);
export type ActivityKind = z.infer<typeof ActivityKind>;

export const ActivityStatus = z.enum(['running', 'completed', 'failed', 'cancelled']);
export type ActivityStatus = z.infer<typeof ActivityStatus>;

/** Why an activity is over. */
export const ActivityEnding = z.enum([
  /** By itself, well or not. */
  'finished',
  'stopped_by_user',
  'stopped_by_agent',
  /** A person stopped the turn, and everything in it. */
  'interrupted',
  /** The next message came, for which the agent has to be free. */
  'next_message',
  /** Nothing but commands was left, for longer than the session lets them keep its machine awake. */
  'time_limit',
  /** The turn was over, and the harness does not say how the activity ended. */
  'turn_ended',
  /** The machine or the runtime on it is gone. */
  'machine_ended',
]);
export type ActivityEnding = z.infer<typeof ActivityEnding>;

/** Given by the harness, and unique within one turn. */
export const ActivityId = z.string().min(1).max(200);

const TITLE_CHARS = 200;
const NAME_CHARS = 200;
const DETAIL_CHARS = 2_000;
const TEXT_CHARS = 8_000;
/** How much of the newest output of a command is kept. */
export const ACTIVITY_OUTPUT_CHARS = 4_000;

/** What a harness says when an activity starts. The same ID may start again after it ended. */
export const ActivityStart = z.object({
  id: ActivityId,
  kind: ActivityKind,
  title: z.string().max(TITLE_CHARS),
  /** The command, or what the agent was told to do. */
  detail: z.string().max(DETAIL_CHARS).nullable(),
  /** The call of a tool that started it, if the harness says so. */
  callId: z.string().nullable(),
  /** The activity that started it. Null: the main agent. */
  parentId: ActivityId.nullable(),
  /** This one can be stopped without stopping the turn. */
  stoppable: z.boolean(),
  /** `start_only`: the harness says that it started, but not what it does or when it ends. */
  reports: z.enum(['progress', 'start_only']),
  /** What kind of agent it is, as its harness calls it. */
  role: z.string().max(NAME_CHARS).nullish(),
  /** What answers it, when that is known from the start. */
  model: z.string().max(NAME_CHARS).nullish(),
  /** Where a command runs. */
  cwd: z.string().max(DETAIL_CHARS).nullish(),
  /** A person can write to this agent while it works. Missing: no. */
  takesMessages: z.boolean().optional(),
});
export type ActivityStart = z.infer<typeof ActivityStart>;

export const Activity = z.object({
  ...ActivityStart.shape,
  turnId: Id,
  status: ActivityStatus,
  /** Null while it runs. */
  ending: ActivityEnding.nullable(),
  exitCode: z.number().int().nullable(),
  /** What it answered, or why it failed. */
  result: z.string().max(TEXT_CHARS).nullable(),
  /** Somebody asked for it to stop, and it has not yet. */
  stopping: z.boolean(),
  startedAt: Timestamp,
  endedAt: Timestamp.nullable(),
  /** What an agent used until now. Missing: its harness does not say. */
  tokens: z.number().int().nonnegative().nullish(),
  /** When its harness last told something about it. Missing in older ones. */
  lastActivityAt: Timestamp.optional(),
  /** A person wrote to it, so that its answer is not only about what the main agent wanted. */
  takenOver: z.boolean().optional(),
});
export type Activity = z.infer<typeof Activity>;

export const ActivityProgress = z.object({
  tokens: z.number().int().nonnegative().optional(),
  model: z.string().max(NAME_CHARS).optional(),
});
export type ActivityProgress = z.infer<typeof ActivityProgress>;

/** What adapters report about activities. Calls of tools and questions carry an `activityId` instead. */
export const ActivityHarnessEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('activity.started'), activity: ActivityStart }),
  /** A whole text that a subagent wrote. */
  z.object({ type: z.literal('activity.message'), activityId: ActivityId, text: z.string().max(TEXT_CHARS) }),
  /** The newest part of a command's output, instead of the one before. */
  z.object({
    type: z.literal('activity.output'),
    activityId: ActivityId,
    tail: z.string().max(ACTIVITY_OUTPUT_CHARS),
  }),
  /** An agent got on. What is left out is as before. */
  z.object({ type: z.literal('activity.progress'), activityId: ActivityId, ...ActivityProgress.shape }),
  z.object({
    type: z.literal('activity.ended'),
    activityId: ActivityId,
    status: ActivityStatus.exclude(['running']),
    /** `stopped`: on purpose. The platform knows whether a person had asked for that. */
    ending: z.enum(['finished', 'stopped', 'next_message', 'time_limit']),
    exitCode: z.number().int().nullable(),
    result: z.string().max(TEXT_CHARS).nullable(),
  }),
  /** `waiting`: the main agent has answered, and only goes on when something in the background ends. */
  z.object({
    type: z.literal('agent.state'),
    state: z.enum(['working', 'waiting']),
    /** It did not answer: a person stopped it, and nothing else. */
    stopped: z.boolean().optional(),
  }),
]);
export type ActivityHarnessEvent = z.infer<typeof ActivityHarnessEvent>;

export const AGENT_MESSAGE_CHARS = TEXT_CHARS;
/** What a person writes to one agent, and not to the main one. */
export const PostActivityMessage = z.object({ body: z.string().trim().min(1).max(AGENT_MESSAGE_CHARS) });
export type PostActivityMessage = z.infer<typeof PostActivityMessage>;

/** Cuts a text to what the field of an activity takes. */
export const activityText = (text: string, field: 'title' | 'detail' | 'text'): string => {
  const limit = { title: TITLE_CHARS, detail: DETAIL_CHARS, text: TEXT_CHARS }[field];
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
};
