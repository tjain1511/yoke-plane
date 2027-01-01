import type { Activity } from '@yoke/contracts';
import { cn, IconButton, Popover, PopoverContent, PopoverTrigger, StatusGlyph } from '@yoke/ui';
import { ChevronDown, PanelRight } from 'lucide-react';
import { useId, useState } from 'react';
import { useOpenBackground } from '../background/open-background.ts';
import { useConnectorNames } from '../connectors/use-connector-names.ts';
import { useOrg } from '../shell/org-context.ts';
import {
  activityState,
  type AgentState,
  agentState,
  countKinds,
  describeAgent,
  isRunning,
  KIND_LABELS,
  latestNews,
  showActivity,
  sortActivities,
} from './activities.ts';
import { ActivityStatusIcon, Elapsed } from './activity-card.tsx';
import { StopActivity } from './activity-stop.tsx';
import { focusComposer } from './focus.ts';
import { activityKey, allParts, type Timeline } from './timeline.ts';

interface ActivityListProps {
  timeline: Timeline;
  /** Called before the conversation shows one, to get out of its way. */
  onJump?: () => void;
}

/** Everything that runs now and what ended last, and what the agent itself does. */
export function ActivityList({ timeline, onJump }: ActivityListProps) {
  const { activities } = timeline;
  const { running, recent } = sortActivities(activities);
  const placed = new Set(
    timeline.items.flatMap((item) =>
      item.kind === 'assistant'
        ? allParts(item.parts).flatMap((part) => (part.type === 'activity' ? part.key : []))
        : [],
    ),
  );
  const rows = (listed: readonly Activity[]) =>
    listed.map((activity) => (
      <ActivityRow
        key={activityKey(activity)}
        activity={activity}
        onLeave={onJump}
        onJump={
          placed.has(activityKey(activity))
            ? () => {
                onJump?.();
                showActivity(activity, activities);
              }
            : null
        }
      />
    ));
  return (
    <div className="grid min-w-0 gap-3">
      <AgentRow state={agentState(timeline)} />
      {running.length > 0 && <Rows title="Running">{rows(running)}</Rows>}
      {recent.length > 0 && <Rows title="Ended">{rows(recent)}</Rows>}
      {running.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Your next message waits for subagents, and ends background tasks.
        </p>
      )}
    </div>
  );
}

function AgentRow({ state }: { state: AgentState }) {
  return (
    <p className="flex min-w-0 items-baseline justify-between gap-3">
      <span className="font-medium">Main agent</span>
      <span className="min-w-0 text-right text-xs text-muted-foreground">{describeAgent(state)}</span>
    </p>
  );
}

function Rows({ title, children }: { title: string; children: React.ReactNode }) {
  const headingId = useId();
  return (
    <div className="grid min-w-0 gap-1.5">
      <p id={headingId} className="text-xs text-muted-foreground">
        {title}
      </p>
      <ul aria-labelledby={headingId} className="grid min-w-0 gap-2">
        {children}
      </ul>
    </div>
  );
}

function ActivityRow({
  activity,
  onJump,
  onLeave,
}: {
  activity: Activity;
  onJump: (() => void) | null;
  onLeave: (() => void) | undefined;
}) {
  const open = useOpenBackground();
  const title = (
    <>
      <span className="sr-only">{KIND_LABELS[activity.kind]}: </span>
      {activity.title}
    </>
  );
  const className = cn(
    'block max-w-full truncate text-left',
    activity.kind !== 'subagent' && 'font-mono text-xs leading-5',
  );
  return (
    <li className="flex min-w-0 items-start gap-2">
      <span className="flex h-5 items-center">
        <ActivityStatusIcon kind={activity.kind} status={activity.status} />
      </span>
      <div className="min-w-0 flex-1">
        {onJump ? (
          <button
            type="button"
            title="Show in the conversation"
            className={cn(className, 'touch-target relative rounded-sm underline-offset-4 hover:underline')}
            onClick={onJump}
          >
            {title}
          </button>
        ) : (
          <span className={className}>{title}</span>
        )}
        <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
          {activityState(activity)}
          <Elapsed startedAt={activity.startedAt} endedAt={activity.endedAt} />
        </p>
      </div>
      <StopActivity activity={activity} compact />
      {open && (
        <IconButton
          label={`Show ${activity.title} beside the conversation`}
          className="size-8"
          onClick={() => {
            onLeave?.();
            open(activity);
          }}
        >
          <PanelRight aria-hidden />
        </IconButton>
      )}
    </li>
  );
}

/** Next to the composer while anything runs. Opens the list. */
export function ActivityIndicator({ timeline, sessionId }: { timeline: Timeline; sessionId: string }) {
  const { slug } = useOrg();
  const { names } = useConnectorNames(slug, sessionId);
  const [open, setOpen] = useState(false);
  const running = timeline.activities.filter(isRunning);
  const summary = countKinds(running);
  const news = latestNews(timeline, names);
  return (
    <>
      <span role="status" className="sr-only">
        {summary === '' ? '' : `Running: ${countKinds(running, ', ')}`}
      </span>
      {/* Stays while it is open, so that nobody loses what they are reading. */}
      {(running.length > 0 || open) && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger className="arrive inline-flex min-h-8 max-w-full min-w-0 items-center gap-2 justify-self-start rounded-full border border-border bg-card px-3 py-1 text-xs transition-colors hover:bg-muted/50 pointer-coarse:min-h-11">
            {running.length > 0 && <StatusGlyph state="working" className="shrink-0" />}
            <span className="shrink-0">{summary === '' ? 'Nothing runs any more' : summary}</span>
            {/* Changes all the time. The list says the same to who cannot see it. */}
            {news !== null && (
              <span aria-hidden className="min-w-0 truncate text-muted-foreground">
                {news}
              </span>
            )}
            <ChevronDown
              aria-hidden
              className={cn(
                'size-3.5 shrink-0 text-muted-foreground transition-transform',
                !open && 'rotate-180',
              )}
            />
          </PopoverTrigger>
          <PopoverContent
            side="top"
            align="start"
            aria-label="Activity in this session"
            className="max-h-[min(28rem,var(--radix-popover-content-available-height))] w-96 overflow-y-auto overscroll-contain"
            onCloseAutoFocus={(event) => {
              // It went to the conversation, or there is no button left to go back to.
              if (jumped(event.currentTarget)) event.preventDefault();
              else if (running.length === 0) {
                event.preventDefault();
                focusComposer();
              }
            }}
          >
            <ActivityList
              timeline={timeline}
              onJump={() => {
                setOpen(false);
              }}
            />
          </PopoverContent>
        </Popover>
      )}
    </>
  );
}

/** Whether the focus is somewhere on the page on purpose, not in what just closed. */
function jumped(panel: EventTarget | null) {
  const { activeElement } = document;
  return (
    activeElement !== null &&
    activeElement !== document.body &&
    !(panel instanceof Node && panel.contains(activeElement))
  );
}
