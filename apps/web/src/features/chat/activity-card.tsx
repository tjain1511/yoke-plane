import type { Activity } from '@yoke/contracts';
import { Button, CodeBlock, CollapsibleCard, cn, StatusGlyph, StatusText } from '@yoke/ui';
import {
  Bot,
  Check,
  CircleSlash,
  type LucideIcon,
  PanelRight,
  ShieldQuestion,
  SquareTerminal,
  X,
} from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useOpenBackground } from '../background/open-background.ts';
import {
  activityCardId,
  activityState,
  countKinds,
  formatElapsed,
  isRunning,
  KIND_LABELS,
  nowDoing,
} from './activities.ts';
import { BringIn, StopActivity } from './activity-controls.tsx';
import { AskedQuestion } from './question-card.tsx';
import { useChat } from './chat-context.ts';
import { Markdown, SentMarkdown } from './markdown.tsx';
import { type ActivityPart, allParts, approvalOf, type AssistantPart } from './timeline.ts';
import { CompactionNote } from './compaction-note.tsx';
import { CommandNote, HookNote } from './plugin-notes.tsx';
import { SkillNote } from './skill-note.tsx';
import { ApprovalCard, DeniedNote, ToolCard } from './tool-card.tsx';

const STATUS_LOOKS: Record<Activity['status'], { icon: LucideIcon | null; tone: string }> = {
  running: { icon: null, tone: 'text-info' },
  completed: { icon: Check, tone: 'text-success' },
  failed: { icon: X, tone: 'text-destructive' },
  cancelled: { icon: CircleSlash, tone: 'text-muted-foreground' },
};

export function ActivityStatusIcon({ kind, status }: Pick<Activity, 'kind' | 'status'>) {
  const { icon: Icon, tone } = STATUS_LOOKS[status];
  return Icon ? (
    <Icon aria-hidden className={cn('size-3.5 shrink-0', tone)} />
  ) : (
    <StatusGlyph state={kind === 'subagent' ? 'working' : 'tool'} className={cn('shrink-0', tone)} />
  );
}

/** How long it has been running, or how long it took. Silent: it changes every second. */
export function Elapsed({ startedAt, endedAt }: Pick<Activity, 'startedAt' | 'endedAt'>) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (endedAt !== null) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [endedAt]);
  const end = endedAt === null ? now : Date.parse(endedAt);
  return (
    <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
      {formatElapsed(end - Date.parse(startedAt))}
    </span>
  );
}

const ACTIVITY_ICONS: Record<Activity['kind'], LucideIcon> = {
  subagent: Bot,
  background_command: SquareTerminal,
  other: SquareTerminal,
};

/** The questions of an agent and of those inside it, each with the one that asks. */
function questionsOf({ activity, parts }: ActivityPart): { asker: string; part: AssistantPart }[] {
  return parts.flatMap((part) => {
    if (part.type === 'activity') return questionsOf(part);
    return approvalOf(part)?.status === 'pending' ? { asker: activity.title, part } : [];
  });
}

/** Subagents that were started one after the other belong together. */
export function ActivityGroup({ parts }: { parts: readonly ActivityPart[] }) {
  const headingId = useId();
  const [first] = parts;
  if (parts.length === 1 && first) return <ActivityCard part={first} />;
  const activities = parts.map(({ activity }) => activity);
  const count = (label: string, matches: (activity: Activity) => boolean) => ({
    label,
    found: activities.filter(matches).length,
  });
  const states = [
    count('running', isRunning),
    count('done', ({ status }) => status === 'completed'),
    count('failed', ({ status }) => status === 'failed'),
    count('stopped', ({ status }) => status === 'cancelled'),
  ].filter(({ found }) => found > 0);
  return (
    <section aria-labelledby={headingId} className="arrive grid min-w-0 gap-1.5">
      <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <span id={headingId} className="font-medium text-foreground">
          {countKinds(activities)}
        </span>
        {states.map(({ label, found }) => `${String(found)} ${label}`).join(' · ')}
      </p>
      {parts.map((part) => (
        <ActivityCard key={part.key} part={part} />
      ))}
    </section>
  );
}

/** A subagent or a command: closed, one line says what it does now; open, everything it did. */
export function ActivityCard({ part, nested = false }: { part: ActivityPart; nested?: boolean }) {
  const { connectors } = useChat();
  const { activity } = part;
  const running = isRunning(activity);
  const Icon = ACTIVITY_ICONS[activity.kind];
  const asks = allParts(part.parts).some((inner) => approvalOf(inner)?.status === 'pending');
  const doing = running ? nowDoing(part, connectors) : null;
  return (
    <div id={activityCardId(activity)} className="arrive grid min-w-0 scroll-my-6 gap-1.5">
      <CollapsibleCard
        summary={
          <>
            <Icon aria-hidden className="size-4 shrink-0 self-start text-muted-foreground max-sm:hidden" />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span
                className={cn(
                  'truncate',
                  activity.kind === 'subagent' ? 'font-medium' : 'font-mono text-xs leading-5',
                )}
              >
                <span className="sr-only">{KIND_LABELS[activity.kind]}:</span> {activity.title}
              </span>
              {doing !== null && <span className="truncate text-xs text-muted-foreground">{doing}</span>}
            </span>
            <span className="flex shrink-0 items-center gap-1.5 self-start text-xs leading-5">
              {asks ? (
                <ShieldQuestion aria-hidden className="size-3.5 text-warning" />
              ) : (
                <ActivityStatusIcon kind={activity.kind} status={activity.status} />
              )}
              <span className="max-sm:max-w-24 max-sm:truncate">
                {running && !asks ? (
                  <StatusText>{activityState(activity)}</StatusText>
                ) : (
                  activityState(activity)
                )}
              </span>
              <Elapsed startedAt={activity.startedAt} endedAt={activity.endedAt} />
            </span>
          </>
        }
      >
        <ActivityDetails part={part} />
      </CollapsibleCard>
      {/* Outside of what can be closed: somebody has to answer them. */}
      {!nested &&
        questionsOf(part).map(({ asker, part: question }) => {
          const approval = approvalOf(question);
          return approval && <ApprovalCard key={approval.id} approval={approval} asker={asker} />;
        })}
    </div>
  );
}

/** `alone`: there is nothing around it that it belongs to, so its way to a page of its own is left out. */
export function ActivityDetails({ part, alone = false }: { part: ActivityPart; alone?: boolean }) {
  const open = useOpenBackground();
  const { activity, parts, output } = part;
  const { detail, title, result, kind } = activity;
  const isAgent = kind === 'subagent';
  // An agent's result is what it said last, which is there already.
  const saidLast = parts.findLast((inner) => inner.type === 'text')?.text.trim();
  const ownResult = result !== null && result.trim() !== saidLast ? result : null;
  return (
    <div className="grid min-w-0 gap-3">
      {detail !== null && detail !== title && (
        <CodeBlock title={isAgent ? 'Task' : 'Command'} code={detail} wrap className="max-h-40" />
      )}
      {activity.reports === 'start_only' && (
        <p className="text-muted-foreground">
          This agent only reports that a subagent started, not what it does or how it ends.
        </p>
      )}
      {parts.length > 0 && (
        <div role="group" aria-label={`What ${title} did`} className="grid min-w-0 gap-3">
          {parts.map((inner) => (
            <InnerPart key={inner.key} part={inner} />
          ))}
        </div>
      )}
      {output !== null && output.trim() !== '' ? (
        <CodeBlock title="Latest output" code={output} wrap className="max-h-64" />
      ) : (
        !isAgent && isRunning(activity) && <p className="text-muted-foreground">No output yet.</p>
      )}
      {ownResult !== null && (
        <p
          className={cn(
            'wrap-anywhere whitespace-pre-wrap',
            activity.status === 'failed' && 'text-destructive',
          )}
        >
          {ownResult}
        </p>
      )}
      {!alone && (
        <div className="flex flex-wrap gap-2 empty:hidden">
          <StopActivity activity={activity} />
          <BringIn activity={activity} />
          {open && activity.reports !== 'start_only' && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                open(activity);
              }}
            >
              <PanelRight aria-hidden />
              {isAgent ? 'Show beside the conversation' : 'Show all output'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function InnerPart({ part }: { part: AssistantPart }) {
  switch (part.type) {
    case 'text':
      if (part.from === 'person') {
        return (
          <div className="grid max-w-[85%] min-w-0 gap-2 justify-self-end rounded-2xl rounded-br-md bg-secondary px-4 py-2.5 wrap-anywhere text-secondary-foreground [--muted:var(--background)]">
            <span className="sr-only">You said: </span>
            <SentMarkdown text={part.text} />
          </div>
        );
      }
      return (
        <div className="grid min-w-0 gap-3 leading-relaxed wrap-anywhere">
          <Markdown text={part.text} />
        </div>
      );
    case 'tool':
      return <ToolCard part={part} nested />;
    case 'approval':
      // While it waits for an answer it is below the card.
      return part.approval.status === 'pending' ? null : <ApprovalCard approval={part.approval} />;
    case 'question':
      return <AskedQuestion part={part} />;
    case 'denied':
      return <DeniedNote {...part} />;
    case 'skill':
      return <SkillNote skill={part.skill} />;
    case 'command':
      return <CommandNote command={part.command} />;
    case 'hook':
      return <HookNote run={part.run} />;
    case 'compacted':
      return <CompactionNote compaction={part.compaction} />;
    case 'activity':
      return <ActivityCard part={part} nested />;
  }
}
