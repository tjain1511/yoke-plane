import type { Activity, Session } from '@yoke/contracts';
import { Button, IconButton, RelativeTime, StatusText } from '@yoke/ui';
import { ArrowLeft, SquareTerminal } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { useProcesses } from '../../api/background-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { activityState, isRunning, KIND_LABELS } from '../chat/activities.ts';
import { ActivityDetails, ActivityStatusIcon, Elapsed } from '../chat/activity-card.tsx';
import { BringIn, StopActivity, useActivityControls } from '../chat/activity-controls.tsx';
import { type ActivityPart, activeTurn, findActivity, type Timeline } from '../chat/timeline.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { formatTokens } from '../usage/amounts.ts';
import { Quiet } from '../workspace/parts.tsx';
import type { WorkspaceContextValue } from '../workspace/workspace-context.ts';
import { PortsLink, processFacts } from './process-line.tsx';
import { CommandOutput } from './command-output.tsx';
import { ReadingChat } from './reading-chat.tsx';
import { WriteToAgent } from './write-to-agent.tsx';
import { useFollow } from './use-follow.ts';

interface ActivityViewProps {
  org: string;
  session: Session;
  access: SessionAccess;
  timeline: Timeline;
  turnId: string;
  activityId: string;
  openTerminal: WorkspaceContextValue['openTerminal'];
  onBack: () => void;
}

/** One agent or command by itself: what it did and does, or what it writes. */
export function ActivityView({
  org,
  session,
  access,
  timeline,
  turnId,
  activityId,
  openTerminal,
  onBack,
}: ActivityViewProps) {
  const activity = timeline.activities.find(({ id, turnId: of }) => id === activityId && of === turnId);
  const back = useRef<HTMLButtonElement>(null);
  // What was pressed to get here is gone.
  useEffect(() => {
    back.current?.focus({ preventScroll: true });
  }, [activityId]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border px-2 py-1">
        <IconButton ref={back} label="Back to the overview" className="size-8" onClick={onBack}>
          <ArrowLeft aria-hidden />
        </IconButton>
        {activity && (
          <>
            <ActivityStatusIcon kind={activity.kind} status={activity.status} />
            <h3 className="min-w-0 flex-1 truncate text-sm font-medium" title={activity.title}>
              <span className="sr-only">{KIND_LABELS[activity.kind]}: </span>
              {activity.title}
            </h3>
            <StopActivity activity={activity} compact />
          </>
        )}
      </div>
      {activity ? (
        <Contents
          {...{ org, session, access, timeline, activity, openTerminal }}
          part={findActivity(timeline, turnId, activityId)}
        />
      ) : (
        <Quiet>This is not among what ran last. Earlier messages of the conversation may have it.</Quiet>
      )}
    </div>
  );
}

function Contents({
  org,
  session,
  access,
  timeline,
  activity,
  part,
  openTerminal,
}: Pick<ActivityViewProps, 'org' | 'session' | 'access' | 'timeline' | 'openTerminal'> & {
  activity: Activity;
  part: ActivityPart | undefined;
}) {
  const isAgent = activity.kind === 'subagent';
  const running = isRunning(activity);
  const shown: ActivityPart = part ?? {
    ...{ type: 'activity', key: activity.id, activity, parts: [], output: null },
  };
  const process = useProcesses(org, session).data?.items.find(
    (one) => one.activity?.id === activity.id && one.activity.turnId === activity.turnId,
  );
  const directory = activity.cwd ?? process?.cwd ?? null;
  const { ref, onScroll } = useFollow(part, running);
  const facts: [name: string, value: ReactNode][] = [];
  if (activity.role) facts.push(['Kind', activity.role]);
  if (activity.model) facts.push(['Model', activity.model]);
  if (activity.tokens != null) facts.push(['Tokens', formatTokens(activity.tokens)]);
  if (directory !== null) facts.push(['Directory', <span className="font-mono text-xs">{directory}</span>]);
  if (process) facts.push(['Uses', processFacts(process).join(' · ')]);
  if (process && process.ports.length > 0) facts.push(['Listens on', <PortsLink ports={process.ports} />]);
  if (isAgent && running && activity.lastActivityAt !== undefined) {
    facts.push(['Last active', <RelativeTime value={activity.lastActivityAt} />]);
  }
  // Its turn can go on after it has ended, and the machine has the output for as long.
  const live = activeTurn(timeline)?.id === activity.turnId && session.machine?.status === 'running';
  return (
    <>
      <div
        ref={ref}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 py-4 text-sm"
        {...(isAgent && { onScroll })}
      >
        <p className="flex items-center gap-2 text-muted-foreground">
          {running ? <StatusText>{activityState(activity)}</StatusText> : activityState(activity)}
          <Elapsed startedAt={activity.startedAt} endedAt={activity.endedAt} />
        </p>
        {facts.length > 0 && (
          <dl className="grid grid-cols-1 gap-2">
            {facts.map(([name, value]) => (
              <div key={name} className="flex items-baseline justify-between gap-4">
                <dt className="shrink-0 text-muted-foreground">{name}</dt>
                <dd className="min-w-0 text-right wrap-anywhere">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {directory !== null && openTerminal && session.machine?.status === 'running' && (
          <Button
            size="sm"
            variant="outline"
            className="justify-self-start self-start"
            onClick={() => {
              openTerminal(directory);
            }}
          >
            <SquareTerminal aria-hidden />
            Open a terminal there
          </Button>
        )}
        {isAgent ? (
          <ReadingChat {...{ org, session, access }}>
            {shown.parts.length === 0 && timeline.hasMore && (
              <p className="text-muted-foreground">
                What it did is further up in the conversation, which is not loaded yet.
              </p>
            )}
            <ActivityDetails part={shown} alone />
          </ReadingChat>
        ) : (
          <CommandOutput
            key={activity.id}
            {...{ org, activity, live }}
            sessionId={session.id}
            tail={shown.output}
          />
        )}
      </div>
      <Talk activity={activity} harness={session.harness} />
    </>
  );
}

/** How a person can go on with it: by writing to it, or else by telling the main agent about it. */
function Talk({ activity, harness }: { activity: Activity; harness: Session['harness'] }) {
  const controls = useActivityControls();
  if (controls === null) return null;
  const isAgent = activity.kind === 'subagent';
  if (isAgent && isRunning(activity) && activity.takesMessages && !activity.stopping) {
    return <WriteToAgent activity={activity} onWrite={controls.writeTo} />;
  }
  return (
    <div className="grid shrink-0 justify-items-start gap-2 border-t border-border px-4 py-3 text-sm">
      <p className="text-xs text-muted-foreground">
        {isAgent && isRunning(activity)
          ? `${HARNESS_NAMES[harness]} lets only its main agent write to a subagent. Bring this one into the conversation, and the main agent gets what it did so far with your next message.`
          : 'The main agent gets what it did, and how it ended, with your next message.'}
      </p>
      <BringIn activity={activity} />
    </div>
  );
}
