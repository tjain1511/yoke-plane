import type { Activity, BackgroundProcess, Session } from '@yoke/contracts';
import { cn } from '@yoke/ui';
import { activityState, KIND_LABELS, nowDoing, runningOf } from '../chat/activities.ts';
import { ActivityStatusIcon, Elapsed } from '../chat/activity-card.tsx';
import { StopActivity, StopAll } from '../chat/activity-controls.tsx';
import { activityKey, findActivity, type Timeline } from '../chat/timeline.ts';
import { useConnectorNames } from '../connectors/use-connector-names.ts';
import { PanelSection } from '../panel/panel-section.tsx';
import { useOpenBackground } from './open-background.ts';
import { PortsLink, PROCESS_LINE, processFacts, ProcessLine, useLeftRunning } from './process-line.tsx';

interface BackgroundSectionProps {
  org: string;
  session: Session;
  /** Whether the person may end something. */
  canStop: boolean;
  timeline: Timeline;
}

/** What runs right now next to the agent, and what the machine still has of earlier turns. Nothing else. */
export function BackgroundSection({ org, session, canStop, timeline }: BackgroundSectionProps) {
  const { processes, left, others } = useLeftRunning(org, session, canStop);
  const running = runningOf(timeline.activities);
  const count = running.length + left.length;
  if (count === 0) return null;
  const ofActivity = ({ turnId, id }: Activity) =>
    processes.find(({ activity }) => activity?.id === id && activity.turnId === turnId);
  return (
    <PanelSection title="Background" count={count} action={<StopAll activities={running} others={others} />}>
      <ul aria-label="Background work" className="-mx-2 grid grid-cols-1">
        {running.map((activity) => (
          <ActivityLine
            key={activityKey(activity)}
            {...{ org, session, activity, timeline }}
            process={ofActivity(activity)}
          />
        ))}
        {left.map((process) => (
          <ProcessLine key={process.id} {...{ org, process, canStop }} sessionId={session.id} />
        ))}
      </ul>
    </PanelSection>
  );
}

function ActivityLine({
  org,
  session,
  activity,
  timeline,
  process,
}: {
  org: string;
  session: Session;
  activity: Activity;
  timeline: Timeline;
  process?: BackgroundProcess | undefined;
}) {
  const open = useOpenBackground();
  const { names } = useConnectorNames(org, session.id);
  const part = findActivity(timeline, activity.turnId, activity.id);
  const doing = !activity.stopping && part ? nowDoing(part, names) : null;
  return (
    <li className={PROCESS_LINE}>
      <button
        type="button"
        disabled={open === null}
        className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1.5 text-left focus-visible:-outline-offset-2"
        onClick={() => open?.(activity)}
      >
        <ActivityStatusIcon kind={activity.kind} status={activity.status} />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span
            className={cn('truncate', activity.kind !== 'subagent' && 'font-mono text-xs leading-5')}
            title={activity.title}
          >
            <span className="sr-only">{KIND_LABELS[activity.kind]}: </span>
            {activity.title}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {[doing ?? activityState(activity), ...(process ? processFacts(process) : [])].join(' · ')}
          </span>
        </span>
        <Elapsed startedAt={activity.startedAt} endedAt={activity.endedAt} />
      </button>
      {process && <PortsLink ports={process.ports} />}
      <StopActivity activity={activity} compact />
    </li>
  );
}
