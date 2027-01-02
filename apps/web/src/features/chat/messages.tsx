import {
  type DataMessagePartProps,
  MessagePrimitive,
  type TextMessagePartProps,
  type ToolCallMessagePartProps,
  useAuiState,
} from '@assistant-ui/react';
import { BusyMark, Button, cn, CopyButton, InfoTip, StatusText } from '@yoke/ui';
import { CircleAlert, MessageSquareQuote } from 'lucide-react';
import { sentence } from '../../lib/format.ts';
import { SentImages, type SentImagesProps } from '../attachments/sent-images.tsx';
import { EFFORT_NAMES, modelLabel, reportedEffort } from '../models/models.ts';
import { formatTokens, formatUsd, totalTokens } from '../usage/amounts.ts';
import { useChat } from './chat-context.ts';
import { Markdown, SentMarkdown } from './markdown.tsx';
import { NoticeView } from './notices.tsx';
import { ActivityGroup } from './activity-card.tsx';
import {
  type ActivityPart,
  type ApprovalPart,
  type AssistantPart,
  type DeniedPart,
  isFinished,
  type QuestionPart,
  type TimelineItem,
  type CommandPart,
  type CompactedPart,
  type HookPart,
  type SkillPart,
  type ToolPart,
} from './timeline.ts';
import type { Outgoing } from './drafts.ts';
import { TokenBreakdown } from './token-breakdown.tsx';
import { CompactionNote } from './compaction-note.tsx';
import { CommandNote, HookNote } from './plugin-notes.tsx';
import { QueuedNote } from './queued-note.tsx';
import { AskedQuestion } from './question-card.tsx';
import { SkillNote } from './skill-note.tsx';
import { ApprovalCard, DeniedNote, ToolCard } from './tool-card.tsx';

/** Undefined for the empty message the library adds while it waits for an answer. */
const useItem = () =>
  useAuiState((state) => state.message.metadata.custom['item']) as TimelineItem | undefined;

interface UserContentProps extends Pick<SentImagesProps, 'srcOf'> {
  message: Outgoing;
  failed?: boolean;
}

export function UserContent({ message: { body, attachments }, srcOf, failed = false }: UserContentProps) {
  return (
    <>
      {attachments.length > 0 && <SentImages images={attachments} srcOf={srcOf} />}
      {body !== '' && <UserBubble failed={failed} text={body} />}
    </>
  );
}

function UserBubble({ failed, text }: { failed: boolean; text: string }) {
  return (
    // The button stands beside the message, in room that is always there. It comes after it for the keyboard.
    <div className="group/message flex w-full flex-row-reverse items-end gap-1">
      <div
        className={cn(
          'grid max-w-[85%] min-w-0 grid-cols-1 gap-2 rounded-2xl rounded-br-md bg-secondary px-4 py-2.5 wrap-anywhere text-secondary-foreground',
          // Code has the grey of this bubble everywhere else.
          '[--muted:var(--background)]',
          failed && 'border border-destructive/40',
        )}
      >
        <span className="sr-only">You said: </span>
        <SentMarkdown text={text} />
      </div>
      <CopyMessage text={text} />
    </div>
  );
}

/** Copies the Markdown that was written. A mouse sees it over the message, a finger always. */
function CopyMessage({ text, className }: { text: string; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100',
        className,
      )}
    >
      <CopyButton says value={text} label="Copy message" className="text-muted-foreground" />
    </span>
  );
}

export function UserMessage() {
  const item = useItem();
  const { resend, discard, imageUrl } = useChat();
  if (item?.kind !== 'user') return null;
  const { delivery } = item;
  return (
    <MessagePrimitive.Root className="arrive grid justify-items-end gap-1.5">
      {item.about && (
        <p className="flex max-w-[85%] min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <MessageSquareQuote aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">About: {item.about.title ?? 'something in the background'}</span>
        </p>
      )}
      <UserContent message={item} srcOf={imageUrl} failed={delivery === 'failed'} />
      <QueuedNote item={item} />
      {delivery === 'sending' && (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <BusyMark className="size-3" />
          <StatusText>Sending</StatusText>
        </span>
      )}
      {delivery === 'failed' && (
        <div role="alert" className="flex max-w-[85%] flex-wrap items-center justify-end gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 text-destructive">
            <CircleAlert aria-hidden className="size-3.5 shrink-0" />
            Not sent. {sentence(item.error ?? '')}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              resend(item.key);
            }}
          >
            Try again
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              discard(item.key);
            }}
          >
            Discard
          </Button>
        </div>
      )}
    </MessagePrimitive.Root>
  );
}

function TextPartView({ text, status }: TextMessagePartProps) {
  const streaming = status.type === 'running';
  return (
    <div
      data-streaming={streaming}
      className={cn('grid min-w-0 gap-3 leading-relaxed wrap-anywhere', streaming && 'writing')}
    >
      <Markdown text={text} />
    </div>
  );
}

const ToolPartView = ({ artifact }: ToolCallMessagePartProps) => <ToolCard part={artifact as ToolPart} />;

const ApprovalPartView = ({ data }: DataMessagePartProps) => (
  <ApprovalCard approval={(data as ApprovalPart).approval} />
);

const QuestionPartView = ({ data }: DataMessagePartProps) => <AskedQuestion part={data as QuestionPart} />;

function DeniedPartView({ data }: DataMessagePartProps) {
  const { connector, tool, reason, code } = data as DeniedPart;
  return <DeniedNote connector={connector} tool={tool} reason={reason} code={code} />;
}

const SkillPartView = ({ data }: DataMessagePartProps) => <SkillNote skill={(data as SkillPart).skill} />;

const CommandPartView = ({ data }: DataMessagePartProps) => (
  <CommandNote command={(data as CommandPart).command} />
);
const HookPartView = ({ data }: DataMessagePartProps) => <HookNote run={(data as HookPart).run} />;

const CompactedPartView = ({ data }: DataMessagePartProps) => (
  <CompactionNote compaction={(data as CompactedPart).compaction} />
);

const ActivitiesPartView = ({ data }: DataMessagePartProps) => (
  <ActivityGroup parts={data as ActivityPart[]} />
);

const PARTS = {
  Text: TextPartView,
  tools: { Override: ToolPartView },
  data: {
    by_name: {
      approval: ApprovalPartView,
      question: QuestionPartView,
      denied: DeniedPartView,
      skill: SkillPartView,
      command: CommandPartView,
      hook: HookPartView,
      compacted: CompactedPartView,
      activities: ActivitiesPartView,
    },
  },
};

/** What answered, where something other than the default did or the harness says so. */
function TurnFacts({ item }: { item: TimelineItem }) {
  const { shownTurn, models } = useChat();
  const turn = shownTurn(item);
  if (!turn) return null;
  const { model = null, reasoningEffort = null, reportedModel, permissionMode, cost, status } = turn;
  const name = reportedModel ?? model;
  const effort = (reportedModel && reportedEffort(models, reportedModel)) ?? reasoningEffort;
  const facts = [
    ...(name === null ? [] : [modelLabel(models, name)]),
    ...(effort ? [`${EFFORT_NAMES[effort]} effort`] : []),
    ...(permissionMode === 'plan' ? ['Plan mode'] : []),
    ...(cost && totalTokens(cost) > 0
      ? [`${cost.partial ? 'at least ' : ''}${formatTokens(totalTokens(cost))} tokens`]
      : []),
    // For a subscription it is not money, so nothing here may look like it.
    ...(cost?.billed && cost.costMicros !== null ? [formatUsd(cost.costMicros)] : []),
  ];
  if (facts.length === 0) return null;
  const text = facts.join(' · ');
  // The harness says what a turn used when it ends.
  if (!cost && !isFinished(status)) return <span>{text}</span>;
  return <InfoTip content={<TokenBreakdown cost={cost} />}>{text}</InfoTip>;
}

/** What the agent wrote in this message, without the tools it called in between. */
const writtenIn = (parts: readonly AssistantPart[]) =>
  parts.flatMap((part) => (part.type === 'text' ? part.text : [])).join('\n\n');

export function AssistantMessage() {
  const item = useItem();
  if (item?.kind !== 'assistant') return null;
  const text = writtenIn(item.parts);
  const isGrowing = item.parts.some((part) => part.type === 'text' && part.streaming);
  return (
    <MessagePrimitive.Root className="group/message arrive grid min-w-0 gap-3">
      <span className="sr-only">The agent:</span>
      <MessagePrimitive.Parts components={PARTS} />
      <div className="-mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground empty:hidden">
        {text !== '' && !isGrowing && <CopyMessage text={text} className="-ml-1.5 pointer-coarse:-ml-3" />}
        <TurnFacts item={item} />
      </div>
    </MessagePrimitive.Root>
  );
}

export function NoticeMessage() {
  const item = useItem();
  if (item?.kind !== 'notice') return null;
  return (
    <MessagePrimitive.Root className="arrive">
      <NoticeView notice={item.notice} />
    </MessagePrimitive.Root>
  );
}
