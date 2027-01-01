import type { Activity, ActivityEnding, ActivityHarnessEvent } from '@yoke/contracts';
import { err, ok, type Result } from './result.ts';

type Started = Extract<ActivityHarnessEvent, { type: 'activity.started' }>;
type Progress = Extract<ActivityHarnessEvent, { type: 'activity.progress' }>;
type Ended = Extract<ActivityHarnessEvent, { type: 'activity.ended' }>;

export interface ActivityMoment {
  turnId: string;
  now: Date;
}

/**
 * What an activity is after its harness reported something. Null: the report changes nothing, because
 * the activity is already in that state. A harness may start one again after it ended.
 */
export function nextActivity(
  current: Activity | undefined,
  event: Started | Progress | Ended,
  { turnId, now }: ActivityMoment,
): Result<Activity | null> {
  if (event.type === 'activity.started') {
    if (current?.status === 'running') return ok(null);
    const { activity } = event;
    return ok({
      ...activity,
      turnId,
      status: 'running',
      ending: null,
      exitCode: null,
      result: null,
      stopping: false,
      startedAt: now.toISOString(),
      endedAt: null,
      tokens: null,
      lastActivityAt: now.toISOString(),
    });
  }
  if (!current) return err(`activity "${event.activityId}" is not known, because it never started`);
  if (current.status !== 'running') return ok(null);
  const lastActivityAt = now.toISOString();
  if (event.type === 'activity.progress') {
    const { tokens = current.tokens, model = current.model } = event;
    return ok({ ...current, tokens, model, lastActivityAt });
  }
  const { status, exitCode, result } = event;
  const stopped = current.stopping ? 'stopped_by_user' : 'stopped_by_agent';
  const ending = event.ending === 'stopped' ? stopped : event.ending;
  return ok({
    ...{ ...current, status, exitCode, result, ending, stopping: false },
    ...{ endedAt: lastActivityAt, lastActivityAt },
  });
}

/** Why everything that still runs in a turn is over once the turn is. */
export type TurnOver =
  | { by: 'harness'; outcome: 'completed' | 'failed' | 'interrupted' }
  /** The platform ended the turn, usually because it takes the machine away. */
  | { by: 'platform' };

export function activityEndingOf(over: TurnOver): ActivityEnding {
  if (over.by === 'platform') return 'machine_ended';
  return over.outcome === 'interrupted' ? 'interrupted' : 'turn_ended';
}

/**
 * Nothing outlives its turn. What a harness only says the start of has ended with a completed turn, which
 * waits for it. Anything else that nobody saw the end of was stopped.
 */
export function endActivity(activity: Activity, over: TurnOver, now: Date): Activity {
  if (activity.status !== 'running') return activity;
  const waitedFor =
    activity.reports === 'start_only' && over.by === 'harness' && over.outcome === 'completed';
  return {
    ...activity,
    status: waitedFor ? 'completed' : 'cancelled',
    ending: activityEndingOf(over),
    stopping: false,
    endedAt: now.toISOString(),
  };
}

export type StopRefusal = 'ended' | 'not_stoppable' | 'already_stopping';

/** Asks for one activity to stop. It ends when its harness says so. */
export function requestActivityStop(activity: Activity): Result<Activity, StopRefusal> {
  if (activity.status !== 'running') return err('ended');
  if (!activity.stoppable) return err('not_stoppable');
  return activity.stopping ? err('already_stopping') : ok({ ...activity, stopping: true });
}

export type MessageRefusal = 'ended' | 'takes_no_messages';

/** A person writes to one agent, which from then on also works for them. */
export function takeOverActivity(activity: Activity): Result<Activity, MessageRefusal> {
  if (activity.status !== 'running') return err('ended');
  return activity.takesMessages ? ok({ ...activity, takenOver: true }) : err('takes_no_messages');
}

/** What the main agent is told of something that a person's message is about. */
export const ABOUT_CHARS = 12_000;

/**
 * Puts what is known of a subagent or a command in front of a message about it. Of much that it said, the
 * end is what counts.
 */
export function messageAbout(
  { kind, title, detail, status, result }: Activity,
  /** What it said, or the end of its output. */
  said: readonly string[],
  body: string,
): string {
  const what = kind === 'subagent' ? 'subagent' : 'background command';
  const state = status === 'running' ? 'still runs' : `ended (${status})`;
  const all = [...said, ...(result !== null && result !== said.at(-1) ? [result] : [])].join('\n\n');
  const kept = all.length > ABOUT_CHARS ? `[…]\n${all.slice(-ABOUT_CHARS)}` : all;
  return [
    `<about_background_work>`,
    `The message below is about the ${what} "${title}", which ${state}.`,
    ...(detail !== null && detail !== title ? [`It was told: ${detail}`] : []),
    kept === '' ? 'Nothing is known of what it wrote.' : `What it wrote:\n${kept}`,
    `</about_background_work>`,
    '',
    body,
  ].join('\n');
}
