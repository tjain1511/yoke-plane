import type { Activity, ActivityEnding, ActivityKind, TurnStatus } from '@yoke/contracts';
import { type ConnectorNames, toolLabel } from '../connectors/connectors.ts';
import {
  type ActivityPart,
  type AssistantPart,
  activeTurn,
  activityKey,
  allParts,
  findActivity,
  isFinished,
  type Timeline,
} from './timeline.ts';

const KIND_NAMES: Record<ActivityKind, readonly [one: string, many: string]> = {
  subagent: ['subagent', 'subagents'],
  background_command: ['background task', 'background tasks'],
  other: ['other task', 'other tasks'],
};

export const KIND_LABELS: Record<ActivityKind, string> = {
  subagent: 'Subagent',
  background_command: 'Background task',
  other: 'Task',
};

export const isRunning = ({ status }: Pick<Activity, 'status'>) => status === 'running';

/** "2 subagents · 1 background task". Empty for none. */
export function countKinds(activities: readonly Pick<Activity, 'kind'>[], separator = ' · '): string {
  return (Object.keys(KIND_NAMES) as ActivityKind[])
    .flatMap((kind) => {
      const count = activities.filter((activity) => activity.kind === kind).length;
      return count === 0 ? [] : `${String(count)} ${KIND_NAMES[kind][count === 1 ? 0 : 1]}`;
    })
    .join(separator);
}

const ENDINGS: Record<Exclude<ActivityEnding, 'finished'>, string> = {
  stopped_by_user: 'Stopped',
  stopped_by_agent: 'Stopped by the agent',
  interrupted: 'Stopped with the turn',
  next_message: 'Ended for the next message',
  time_limit: 'Ended after the idle time',
  turn_ended: 'Ended with the turn',
  machine_ended: 'Ended with the machine',
};

/** What happened to it, in as few words as a row has room for. */
export function activityState({ status, ending, exitCode, stopping }: Activity): string {
  if (status === 'running') return stopping ? 'Stopping' : 'Running';
  if (ending !== null && ending !== 'finished') return ENDINGS[ending];
  if (status === 'completed') return 'Done';
  return exitCode === null ? 'Failed' : `Failed, exit code ${String(exitCode)}`;
}

/** "8s", "4m 05s", "1h 02m": short, and never narrower than a second ago. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const twoDigits = (value: number) => String(value).padStart(2, '0');
  const minutes = Math.floor(total / 60);
  if (minutes === 0) return `${String(total)}s`;
  if (minutes < 60) return `${String(minutes)}m ${twoDigits(total % 60)}s`;
  return `${String(Math.floor(minutes / 60))}h ${twoDigits(minutes % 60)}m`;
}

/** The parts of tools that say most about a call in one line. */
const TELLING_ARGUMENTS = ['command', 'cmd', 'description', 'file_path', 'path', 'pattern', 'query', 'url'];

function argumentOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const values = value as Record<string, unknown>;
  const name = TELLING_ARGUMENTS.find((key) => typeof values[key] === 'string' && values[key] !== '');
  return name === undefined ? null : String(values[name]);
}

const firstLine = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '') ?? '';
const lastLine = (text: string) => firstLine(text.split('\n').reverse().join('\n'));

const isAsking = (part: AssistantPart) =>
  (part.type === 'tool' || part.type === 'approval') && part.approval?.status === 'pending';

/** What an activity does at this moment, in one line. Null: nothing is known about it. */
export function nowDoing(part: ActivityPart, connectors: ConnectorNames): string | null {
  const { activity, parts, output } = part;
  if (allParts(parts).some(isAsking)) return 'Waits for an approval';
  if (activity.kind !== 'subagent') return output === null ? null : lastLine(output) || null;
  if (activity.reports === 'start_only') return 'The agent only reports that it started';
  const last = parts.at(-1);
  switch (last?.type) {
    case undefined:
      return 'Starting';
    case 'text':
      return firstLine(last.text) || null;
    case 'tool': {
      const { connector, tool } = toolLabel(last, connectors);
      const argument = argumentOf(last.arguments);
      const call = argument === null ? (tool ?? connector) : `${tool ?? connector}: ${firstLine(argument)}`;
      return last.status === 'running' ? call : `Thinking after ${call}`;
    }
    case 'activity':
      return isRunning(last.activity) ? `Waits for: ${last.activity.title}` : 'Thinking';
    case 'approval':
    case 'denied':
    case 'skill':
    case 'command':
    case 'hook':
      return 'Thinking';
  }
}

/** What the one that did something last is doing, if it still runs. */
export function latestNews(timeline: Timeline, connectors: ConnectorNames): string | null {
  const activity = timeline.activities.find((one) => activityKey(one) === timeline.newestActivity);
  if (!activity || !isRunning(activity)) return null;
  const part = findActivity(timeline, activity.turnId, activity.id);
  const doing = part ? nowDoing(part, connectors) : null;
  return doing === null ? null : `${activity.title}: ${doing}`;
}

/** Everything that runs, the oldest first, and what ended last, the newest first. */
export function sortActivities(activities: readonly Activity[], ended = 8) {
  const at = (time: string | null) => (time === null ? 0 : Date.parse(time));
  return {
    running: activities.filter(isRunning).toSorted((a, b) => at(a.startedAt) - at(b.startedAt)),
    recent: activities
      .filter((activity) => !isRunning(activity))
      .toSorted((a, b) => at(b.endedAt) - at(a.endedAt))
      .slice(0, ended),
  };
}

export type AgentState = { status: TurnStatus; waitsFor: string | null } | null;

/** What the main agent does itself, whatever runs next to it. Null: nothing. */
export function agentState(timeline: Timeline): AgentState {
  const turn = activeTurn(timeline);
  if (!turn) return null;
  const running = timeline.activities.filter(
    (activity) => activity.turnId === turn.id && isRunning(activity),
  );
  // Commands end or not. It is not waiting for them the way it waits for an agent.
  const agents = running.filter(({ kind }) => kind === 'subagent');
  return {
    status: turn.status,
    waitsFor: turn.waiting ? countKinds(agents.length > 0 ? agents : running, ' and ') : null,
  };
}

/**
 * What the next message does to the work that keeps an answered turn open. Null: the agent itself still
 * works, or a message waits already, so none can be sent.
 */
export function nextMessageNote(timeline: Timeline): string | null {
  const turn = activeTurn(timeline);
  if (!turn?.waiting) return null;
  if (timeline.turns.some(({ id, status }) => id !== turn.id && !isFinished(status))) return null;
  const waits = timeline.activities.some(
    (activity) => activity.turnId === turn.id && activity.kind === 'subagent' && isRunning(activity),
  );
  return waits ? 'Your message waits for the subagents' : 'Your message ends the background tasks';
}

export function describeAgent(state: AgentState): string {
  if (state === null) return 'Idle';
  if (state.status === 'awaiting_approval') return 'Waits for an approval';
  if (state.waitsFor !== null) {
    return state.waitsFor === '' ? 'Answered' : `Answered, waits for ${state.waitsFor}`;
  }
  return state.status === 'queued' ? 'Queued' : 'Working';
}

export const activityCardId = ({ turnId, id }: Pick<Activity, 'turnId' | 'id'>) => `card-${turnId}-${id}`;

/** Shows the card of an activity, or the closed one around it. False: the conversation does not have it. */
export function showActivity(activity: Activity, all: readonly Activity[]): boolean {
  let current: Activity | undefined = activity;
  while (current) {
    const card = document.getElementById(activityCardId(current));
    if (card) {
      card.scrollIntoView({ block: 'center' });
      card.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
      return true;
    }
    const { parentId, turnId }: Activity = current;
    current = all.find((other) => other.id === parentId && other.turnId === turnId);
  }
  return false;
}
