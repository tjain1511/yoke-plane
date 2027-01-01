import type { Activity, BackgroundProcess, Session } from '@yoke/contracts';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  cn,
  toast,
} from '@yoke/ui';
import { Square, SquareTerminal } from 'lucide-react';
import { errorMessage } from '../../api/api-error.ts';
import { useProcesses, useStopProcess } from '../../api/background-queries.ts';
import { formatBytes } from '../../lib/format.ts';
import { activityState, isRunning, KIND_LABELS, nowDoing, sortActivities } from '../chat/activities.ts';
import { ActivityStatusIcon, Elapsed } from '../chat/activity-card.tsx';
import { StopActivity } from '../chat/activity-stop.tsx';
import { activityKey, findActivity, type Timeline } from '../chat/timeline.ts';
import { useConnectorNames } from '../connectors/use-connector-names.ts';
import { PanelSection } from '../panel/panel-section.tsx';
import { useOpenBackground } from './open-background.ts';

/** Enough to see what has just happened. The conversation has all of them. */
const ENDED_SHOWN = 4;

interface BackgroundSectionProps {
  org: string;
  session: Session;
  /** Whether the person may end something. */
  canStop: boolean;
  timeline: Timeline;
}

/** Everything that runs next to the agent, and what the machine still has of earlier turns. */
export function BackgroundSection({ org, session, canStop, timeline }: BackgroundSectionProps) {
  const processes = useProcesses(org, session).data?.items ?? [];
  const { running, recent } = sortActivities(timeline.activities, ENDED_SHOWN);
  const left = processes.filter(({ activity }) => activity === null);
  if (running.length + recent.length + left.length === 0) return null;
  const now = running.length + left.length;
  const ofActivity = ({ turnId, id }: Activity) =>
    processes.find(({ activity }) => activity?.id === id && activity.turnId === turnId);
  return (
    <PanelSection title="Background" count={now > 0 ? now : undefined}>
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
        {recent.map((activity) => (
          <ActivityLine key={activityKey(activity)} {...{ org, session, activity, timeline }} />
        ))}
      </ul>
    </PanelSection>
  );
}

const LINE = 'flex min-w-0 items-center gap-1 rounded-md pr-1 hover:bg-accent';

/** What the machine says about a process, as far as it is worth a word. */
export function processFacts({ cpuPercent, memoryBytes, ports }: BackgroundProcess): string[] {
  return [
    ...(ports.length > 0 ? [`Port ${ports.join(', ')}`] : []),
    ...(cpuPercent > 0 ? [`${String(cpuPercent)}% CPU`] : []),
    formatBytes(memoryBytes),
  ];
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
  const doing = isRunning(activity) && !activity.stopping && part ? nowDoing(part, names) : null;
  return (
    <li className={LINE}>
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
      <StopActivity activity={activity} compact />
    </li>
  );
}

/** Something that no agent knows of any more. Nobody but the machine can say what it does. */
function ProcessLine({
  org,
  sessionId,
  process,
  canStop,
}: {
  org: string;
  sessionId: string;
  process: BackgroundProcess;
  canStop: boolean;
}) {
  const stop = useStopProcess(org, sessionId);
  const { id, command, startedAt } = process;
  return (
    <li className={cn(LINE, 'px-2 pr-1')}>
      <div className="flex min-h-12 min-w-0 flex-1 items-center gap-3 py-1.5">
        <SquareTerminal aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate font-mono text-xs leading-5" title={command}>
            <span className="sr-only">Process: </span>
            {command}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {['Left running', ...processFacts(process)].join(' · ')}
          </span>
        </span>
        <Elapsed startedAt={startedAt} endedAt={null} />
      </div>
      {canStop && (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button size="sm" variant="ghost" aria-label={`Stop ${command}`} loading={stop.isPending}>
              {!stop.isPending && <Square aria-hidden />}
              Stop
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Stop this process?</AlertDialogTitle>
              <AlertDialogDescription className="wrap-anywhere">
                <code className="font-mono text-xs">{command}</code> and everything that it started will end.
                What it has not saved is lost.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  stop.mutate(id, {
                    onError: (error) => {
                      toast({
                        ...{ variant: 'destructive', title: 'It was not stopped' },
                        description: errorMessage(error),
                      });
                    },
                  });
                }}
              >
                Stop it
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </li>
  );
}
